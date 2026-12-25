import { callable, definePlugin, toaster } from "@decky/api";
import {
  afterPatch,
  ButtonItem,
  PanelSection,
  PanelSectionRow,
  TextField,
} from "@decky/ui";
import { useEffect, useState } from "react";

const disclaimer =
  "Use third-party plugins at your own risk. GitDeck does not endorse them. A matching checksum does not prove safety. Plugins can contain malware, expose private data, cause data loss or conflict with other software. Check the source and back up your data first.";
const fullNotice = [
  "GitDeck helps you find and manage plugins. Its developers, maintainers and contributors do not control third-party repositories, releases or plugins. Search results, version labels and package checks are not security reviews. A trusted source can change or be compromised.",
  "Downloading, installing, updating or removing plugins can introduce malicious files, run code with elevated permissions, change settings, damage files or disrupt your device. Unexpected plugin behaviour and conflicts may affect games, accounts or other plugins. Recovery is not guaranteed.",
  "GitDeck is experimental and provided as is. Subject to applicable law, its developers, maintainers and contributors make no warranty of security, compatibility, accuracy or uninterrupted operation. To the extent permitted by law, they accept no liability for loss or damage caused by third-party content or services outside their control.",
  "Nothing in this notice excludes or limits any right, guarantee, remedy or liability that cannot lawfully be excluded or limited, including under the Australian Consumer Law where it applies.",
];

declare const installedVersion: string;
type Channel = "stable" | "preview";
type SelfUpdate = {
  preview?: boolean;
  version: string;
  status: string;
  tag?: string;
  asset?: { digest: string };
};
type Row = {
  name: string;
  version: string;
  repo: string;
  status?: string;
  tag?: string;
};
type Asset = { id: number; file: string; size: number };
type Release = { repo: string; tag: string; files: Asset[] };
type Preview = Row & {
  current: string;
  digest: string;
  root: boolean;
  verified: boolean;
  file: string;
};
type Args = Record<string, unknown>;
const request = callable<[string, Args], { value: unknown; error?: string }>(
  "request",
);
async function rpc<T>(action: string, args: Args = {}): Promise<T> {
  const result = await request(action, args);
  if (result.error) throw Error(result.error);
  return result.value as T;
}

type Preferences = { hours: number; notify: boolean; last: number; retry: number };
type Scan = {
  rows: Row[];
  own: SelfUpdate;
  channel: Channel;
  complete: boolean;
  settings: Preferences;
  alerts: { key: string; name: string; tag: string }[];
};
const subscribers = new Set<(scan: Scan) => void>();

// The plugin stays mounted when the Quick Access panel closes. The backend
// checks its saved schedule before making any network request.
function startScheduler() {
  let stopped = false;
  let running = false;
  async function tick() {
    if (running || stopped) return;
    running = true;
    try {
      const scan = await rpc<Scan | null>("scan", { scheduled: true });
      if (stopped || !scan) return;
      subscribers.forEach(listener => listener(scan));
      const alerts = scan.alerts;
      if (!alerts.length) return;
      toaster.toast({
        title: alerts.length === 1 ? "GitDeck • Update available" : "GitDeck • " + alerts.length + " new updates",
        body: alerts.slice(0, 2).map(a => a.name + " " + a.tag).join(", ") +
          (alerts.length > 2 ? " and " + (alerts.length - 2) + " more" : ""),
        playSound: false,
        showToast: true,
      });
      await rpc("ack", { keys: alerts.map(a => a.key) });
    } catch (error) {
      console.warn("GitDeck background check failed", error);
    } finally {
      running = false;
    }
  }
  const timer = window.setInterval(tick, 60_000);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    stopObserving();
    subscribers.clear();
  };
}

// Private Loader interface. All changes go through Loader, never direct file edits.
function native(action: "install" | "uninstall") {
  const backend = (
    window as unknown as {
      DeckyBackend?: {
        callable: (name: string) => (...args: unknown[]) => Promise<void>;
      };
    }
  ).DeckyBackend;
  if (!backend?.callable)
    throw Error("This Decky build lacks the required installer interface.");
  return backend.callable("utilities/" + action + "_plugin");
}

type Cleanup = "install" | "update" | "cancel" | "backup";
type Cache = { size: number; count: number; protected: number; policy: Record<Cleanup, boolean> };
type PromptListener = (name: string, version: string, id: string, digest: string) => void;
type Router = {
  call: (...args: unknown[]) => Promise<unknown>;
  addEventListener: (event: string, listener: PromptListener) => void;
  removeEventListener: (event: string, listener: PromptListener) => void;
};

const prompts = new Map<string, string>();
const waiting = new Map<string, unknown[]>();
const cacheListeners = new Set<() => void>();
let detach: (() => void) | undefined;
function stopObserving() {
  waiting.clear();
  prompts.clear();
  const remove = detach;
  detach = undefined;
  remove?.();
}

function observeInstall(args: unknown[]) {
  const backend = (window as unknown as { DeckyBackend?: Router }).DeckyBackend;
  if (!backend?.addEventListener || !backend.call || !backend.removeEventListener) return;
  waiting.set(String(args[3]), args);
  if (detach) return;
  const event = "loader/add_plugin_install_prompt";
  const prompt: PromptListener = (name, version, id, digest) => {
    const request = waiting.get(digest);
    if (request && request[1] === name && request[2] === version) {
      waiting.delete(digest);
      prompts.set(id, digest);
    }
  };
  // Decky dispatches a prompt before it consumes the ZIP. Observe only the
  // matching modal's resolved call and always return Decky's original promise.
  const patch = afterPatch(backend, "call", ([route, id], result) => {
    const digest = prompts.get(id);
    const cancel = route === "utilities/cancel_plugin_install";
    if (digest && (cancel || route === "utilities/confirm_plugin_install")) {
      prompts.delete(id);
      void Promise.resolve(result).then(
        () => rpc("settle", { digest, outcome: cancel ? "cancel" : "confirmed" }),
        () => rpc("settle", { digest, outcome: "unknown" }),
      ).then(() => cacheListeners.forEach(fn => fn()))
        .catch(error => console.warn("GitDeck cleanup deferred", error));
      if (!prompts.size && !waiting.size) queueMicrotask(() => {
        if (!prompts.size && !waiting.size) stopObserving();
      });
    }
    return result;
  });
  detach = () => {
    backend.removeEventListener(event, prompt);
    patch.unpatch();
  };
  backend.addEventListener(event, prompt);
}

async function submit(install: (...args: unknown[]) => Promise<void>, args: unknown[]) {
  try { observeInstall(args); }
  catch (error) { console.warn("GitDeck will reconcile downloads on restart", error); }
  try {
    await install(...args);
  } catch (error) {
    // A transport failure does not prove that Loader discarded its request.
    waiting.delete(String(args[3]));
    if (!prompts.size && !waiting.size) stopObserving();
    throw error;
  }
}

function Panel() {
  const [cache, setCache] = useState<Cache>();
  const [confirmClear, setConfirmClear] = useState(false);
  function updateCache() {
    void rpc<Cache>("downloads").then(next => setCache(current => current ? next : current)).catch(console.warn);
  }
  function cacheToggle(key: Cleanup, label: string) {
    if (!cache) return null;
    return button(label + (cache.policy[key] ? " • On" : " • Off"), () =>
      run("Saving…", async () => {
        setCache(await rpc<Cache>("downloads", { [key]: !cache.policy[key] }));
      }));
  }
  const [prefs, setPrefs] = useState<Preferences>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [partial, setPartial] = useState(false);
  const [channel, setChannel] = useState<Channel>("stable");
  const [own, setOwn] = useState<SelfUpdate>();
  const [rows, setRows] = useState<Row[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<string[]>([]);
  const [release, setRelease] = useState<Release>();
  const [preview, setPreview] = useState<Preview>();
  const [target, setTarget] = useState("");
  const [remove, setRemove] = useState<Row>();
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);

  async function run(label: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setMessage("");
    try {
      await work();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy("");
    }
  }
  function home() {
    setTarget("");
    setRelease(undefined);
    setPreview(undefined);
    setResults([]);
    setRemove(undefined);
    setMessage("");
    setQuery("");
  }
  function applyScan(scan: Scan) {
    setRows(scan.rows);
    setPrefs(scan.settings);
    setPartial(!scan.complete);
    setChannel(scan.channel);
    setOwn({ ...scan.own, version: scan.own.version || installedVersion });
  }
  async function refresh(force = false) {
    setRows(await rpc<Row[]>("inventory"));
    applyScan(await rpc<Scan>("scan", { force }));
  }
  async function checkSelf(force: boolean, choice: Channel) {
    setOwn(undefined);
    setChannel(await rpc<Channel>("self_channel", {channel:choice}));
    try {
      setOwn(await rpc<SelfUpdate>("self_check", { force }));
    } catch (error) {
      setOwn({version:installedVersion, status:"Update check failed. " + String(error)});
    }
    setPrefs(await rpc<Preferences>("preferences"));
  }
  function configure(change: Partial<Preferences>) {
    return run("Saving settings…", async () => {
      setPrefs(await rpc<Preferences>("preferences", change));
    });
  }
  useEffect(() => {
    subscribers.add(applyScan);
    cacheListeners.add(updateCache);
    void run("Checking installed versions…", () => refresh());
    return () => { subscribers.delete(applyScan); cacheListeners.delete(updateCache); };
  }, []);
  useEffect(() => {
    if (!preview) return;
    const digest = preview.digest;
    return () => { void rpc("abandon", { digest }).catch(console.warn); };
  }, [preview?.digest]);
  async function prepare(rel: Release, asset: Asset, expected: string) {
    setPreview(
      await rpc<Preview>("prepare", { repo: rel.repo, id: asset.id, expected }),
    );
  }
  async function choose(repo: string, expected: string) {
    const rel = await rpc<Release>("release", { repo });
    setRelease(rel);
    setTarget(expected);
    if (rel.files.length === 1) await prepare(rel, rel.files[0], expected);
  }
  const button = (label: string, click: () => void, description?: string) => (
    <PanelSectionRow key={label}>
      <ButtonItem
        layout="below"
        disabled={!!busy}
        description={description}
        onClick={click}
      >
        {label}
      </ButtonItem>
    </PanelSectionRow>
  );
  const note = (s: string) => (
    <PanelSectionRow>
      <div
        style={{
          fontSize: 14,
          lineHeight: 1.45,
          overflowWrap: "anywhere",
          padding: "5px 0",
          whiteSpace: "pre-line",
        }}
      >
        {s}
      </div>
    </PanelSectionRow>
  );
  const riskNotice = (
    <>
      <PanelSectionRow>
        <div
          role="note"
          style={{
            borderLeft: "3px solid #ffc466",
            padding: "4px 10px",
            margin: "8px 0",
            fontSize: 14,
            lineHeight: 1.4,
          }}
        >
          <strong style={{ color: "#ffc466" }}>
            Plugin risks and liability
          </strong>
          <div>{disclaimer}</div>
        </div>
      </PanelSectionRow>
      {button(expanded ? "Hide full disclaimer" : "Read full disclaimer", () =>
        setExpanded(!expanded),
      )}
      {expanded &&
        fullNotice.map((paragraph) => (
          <PanelSectionRow key={paragraph}>
            <div style={{ fontSize: 14, lineHeight: 1.45, padding: "5px 0" }}>
              {paragraph}
            </div>
          </PanelSectionRow>
        ))}
    </>
  );
  const linked = rows.filter((r) => r.repo);
  const updates = linked.filter((r) => r.status === "Update available");
  const detail = preview || release || remove || target || results.length > 0;
  return (
    <>
      <PanelSection
        title={
          preview
            ? "Review package"
            : remove
              ? "Confirm removal"
              : release
                ? "Release files"
                : "GitHub releases"
        }
      >
        {detail && button("Back to GitDeck", () => {
          if (!preview) return home();
          void run("Closing preview…", async () => {
            await rpc("abandon", {digest: preview.digest});
            home();
          });
        })}
        {(busy || message) && note(busy || message)}
        {preview ? (
          <>
            {note(
              preview.name +
                "\n" +
                preview.repo +
                " • " +
                preview.tag +
                "\n" +
                preview.file,
            )}
            {note(
              (preview.current ? preview.current + " → " : "Version ") +
                preview.version +
                "\n" +
                (preview.verified
                  ? "GitHub SHA-256 matched"
                  : "No upstream checksum") +
                (preview.root ? "\nRequests root access" : ""),
            )}
            {riskNotice}
            {note(
              "Updates can run uninstall hooks and change data. GitDeck saves the source before Decky asks for confirmation.",
            )}
            {preview.current &&
              !linked.some((r) => r.name === preview.name) &&
              button("Track without installing", () =>
                run("Saving source…", async () => {
                  await rpc("link", { digest: preview.digest });
                  home();
                  await refresh();
                }),
              )}
            {button(
              preview.current
                ? "Review replacement in Decky"
                : "Install with Decky",
              () =>
                run("Opening Decky…", async () => {
                  const install = native("install");
                  const args = await rpc<unknown[]>("install", {
                    digest: preview.digest,
                  });
                  await submit(install, args);
                  home();
                  setMessage(
                    "After Decky finishes, check versions below to verify installation.",
                  );
                }),
            )}
          </>
        ) : remove ? (
          <>
            {note(
              "Remove " +
                remove.name +
                " " +
                remove.version +
                "? Decky will run its uninstall procedure. Plugin data may be lost.",
            )}
            {riskNotice}
            {button("Cancel", home)}
            {button("Confirm uninstall", () =>
              run("Removing plugin…", async () => {
                await native("uninstall")(remove.name);
                const inventory = await rpc<Row[]>("inventory");
                if (inventory.some((r) => r.name === remove.name))
                  throw Error("Plugin is still installed.");
                await rpc("unlink", { name: remove.name });
                home();
                await refresh();
              }),
            )}
          </>
        ) : release ? (
          <>
            {note(release.repo + " • " + release.tag)}
            {!release.files.length &&
              note(
                "This stable release has no packaged ZIP. Source archives are unsupported.",
              )}
            {release.files.length > 0 && riskNotice}
            {release.files.map((a) =>
              button(
                a.file,
                () => run("Checking ZIP…", () => prepare(release, a, target)),
                (a.size / 1048576).toFixed(1) + " MiB",
              ),
            )}
          </>
        ) : (
          <>
            {target && note("Match the installed copy of " + target)}
            <PanelSectionRow>
              <TextField
                value={query}
                disabled={!!busy}
                placeholder="Name or owner/repo"
                onChange={(e) => setQuery(e.target.value)}
              />
            </PanelSectionRow>
            {button("Search GitHub", () =>
              run("Searching…", async () => {
                setResults([]);
                const repos = await rpc<string[]>("search", { query });
                if (!repos.length) setMessage("No results. Try owner/repo.");
                setResults(repos);
              }),
            )}
            {(results.length > 0 || (!detail && linked.length > 0)) &&
              riskNotice}
            {results.length > 0 &&
              note(
                "Selecting a repository downloads its latest stable ZIP for inspection if there is only one.",
              )}
            {results.map((repo) =>
              button(repo, () =>
                run("Finding and checking release…", () =>
                  choose(repo, target),
                ),
              ),
            )}
          </>
        )}
      </PanelSection>
      {!detail && (
        <>
          <PanelSection
            title={
              "Tracked • " + linked.length + "   Updates • " + (updates.length + (own?.asset ? 1 : 0))
            }
          >
            {prefs && note(prefs.last
              ? "Last successful check • " + new Date(prefs.last * 1000).toLocaleString()
              : "No successful check yet")}
            {prefs && prefs.retry * 1000 > Date.now()
              ? note("GitHub rate limit • Retry after " + new Date(prefs.retry * 1000).toLocaleTimeString())
              : partial && note("Some checks failed. The update count may be incomplete.")}
            {button("Check for updates", () =>
              run("Refreshing…", () => refresh(true)),
            )}
            {!linked.length &&
              note(
                "Search above to install a plugin or link an existing one below.",
              )}
          </PanelSection>
          {prefs && <PanelSection title="Settings">
            {button(settingsOpen ? "Hide update settings" : "Update settings",
              () => setSettingsOpen(!settingsOpen))}
            {settingsOpen && <>
              {note("Background checks run while Decky is active. Updates always require confirmation.")}
              {button(prefs.hours ? "Every " + prefs.hours + (prefs.hours === 1 ? " hour" : " hours") : "Background checks off",
                () => {
                  const options = [0, 1, 6, 12, 24];
                  return configure({hours: options[(options.indexOf(prefs.hours) + 1) % options.length]});
                }, "Select to cycle through intervals or turn checks off.")}
              {button(prefs.notify ? "Notifications on" : "Notifications off",
                () => configure({notify: !prefs.notify}),
                "New updates are grouped in a silent notification.")}
              {prefs.notify && button("Test notification", () =>
                run("Sending test…", async () => {
                  toaster.toast({
                    title: "GitDeck",
                    body: "Test notification • Update alerts are enabled.",
                    showToast: true,
                    playSound: false,
                  });
                })
              )}
            </>}
          </PanelSection>}
          <PanelSection title="Downloads">
            {button(cache ? "Hide download settings" : "Download settings", () => {
              setConfirmClear(false);
              if (cache) setCache(undefined);
              else void run("Reading cache…", async () => setCache(await rpc<Cache>("downloads")));
            })}
            {cache && <>
              {note(cache.count + " ZIPs • " + (cache.size / 1048576).toFixed(2) +
                " MiB / 256 MiB" + (cache.protected ? "\n" + cache.protected + " pending • Protected" : ""))}
              {cacheToggle("install", "Delete after install")}
              {cacheToggle("update", "Delete after update")}
              {cacheToggle("cancel", "Delete on cancel")}
              {note("Unused ZIPs expire after 24 hours. Clearing skips pending installs and backups.")}
              {confirmClear ? <>
                {button("Keep downloads", () => setConfirmClear(false))}
                {button("Confirm clear cache", () => run("Clearing…", async () => {
                  setCache(await rpc<Cache>("clear_cache"));
                  setConfirmClear(false);
                }))}
              </> : button("Clear download cache", () => setConfirmClear(true))}
              {cacheToggle("backup", "Keep previous version")}
              {note("Saves one previous plugin ZIP per plugin in data/GitDeck/backups. Settings and game files are excluded. Restore manually through Decky.")}
            </>}
          </PanelSection>
          {own && (
            <PanelSection title={"GitDeck " + own.version}>
              {note(channel === "preview" ? "Update channel • Stable + prereleases" : "Update channel • Stable only")}
              {button(
                channel === "preview" ? "Use stable only" : "Include prereleases",
                () => run("Checking GitDeck releases…", () =>
                  checkSelf(true, channel === "preview" ? "stable" : "preview")
                ),
              )}
              {note(own.status + (own.tag ? " • " + own.tag : "") + (own.preview ? " • Prerelease" : ""))}
              {own.preview && own.asset && note("This is a test build. Switching to stable later will not downgrade GitDeck.")}
              {own.asset && <>
                {note("CommitRegretRepeat/GitDeck\nDecky will ask for confirmation and reload GitDeck. Keep a backup of your settings.")}
                {button("Update GitDeck", () => run("Verifying GitDeck…", async () => {
                  const install = native("install");
                  const args = await rpc<unknown[]>("self_install", {tag:own.tag,digest:own.asset?.digest});
                  await submit(install, args);
                  setMessage("Confirm in Decky. Reopen GitDeck after it reloads to verify the version.");
                }))}
              </>}
            </PanelSection>
          )}
          {linked.map((row) => (
            <PanelSection key={row.name} title={row.name}>
              {note(
                row.repo +
                  "\nInstalled " +
                  row.version +
                  (row.tag ? " • Latest " + row.tag : "") +
                  "\n" +
                  (row.status || "Checking…"),
              )}
              {button(
                row.status === "Update available"
                  ? "Review update"
                  : "View release",
                () =>
                  run("Checking release…", () => choose(row.repo, row.name)),
              )}
              {button("Stop tracking", () =>
                run("Forgetting source…", async () => {
                  await rpc("unlink", { name: row.name });
                  await refresh();
                }),
              )}
              {button("Uninstall…", () => setRemove(row))}
            </PanelSection>
          ))}
          <PanelSection title="Already installed">
            {button(showAll ? "Hide plugins" : "Link installed plugin", () =>
              setShowAll(!showAll),
            )}
            {showAll &&
              rows
                .filter((r) => !r.repo)
                .map((r) =>
                  button(
                    r.name,
                    () => {
                      setTarget(r.name);
                      setQuery(r.name);
                      setMessage("");
                    },
                    "Installed " + r.version,
                  ),
                )}
          </PanelSection>
        </>
      )}
    </>
  );
}

export default definePlugin(() => ({
  name: "GitDeck",
  titleView: <span>GitDeck</span>,
  icon: (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
    >
      <circle cx="6" cy="5" r="3" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="19" r="3" />
      <path d="M6 8v8m12-7c0 6-12 2-12 7" />
    </svg>
  ),
  content: <Panel />,
  onDismount: startScheduler(),
}));
