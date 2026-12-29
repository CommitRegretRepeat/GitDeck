import { callable, definePlugin, toaster } from "@decky/api";
import {
  afterPatch,
  ButtonItem,
  DropdownItem,
  Navigation,
  ToggleField,
  Focusable,
  PanelSection,
  PanelSectionRow,
  TextField,
} from "@decky/ui";
import { openTerms, openChangelog, closeReader } from "./TermsReader";
import { useEffect, useRef, useState } from "react";

declare const termsDocument: string;
const previewWarning =
  "Prereleases may be incomplete, experimental or unstable. Stable only is recommended.";
const risks =
  "Third-party plugins can run malicious code with elevated permissions, expose private data, damage your system or cause data loss. Review the source and back up your data.";

declare const installedVersion: string;
type Channel = "stable" | "preview";
type SelfUpdate = {
  notes?: string;
  preview?: boolean;
  version: string;
  status: string;
  tag?: string;
  asset?: { digest: string };
};
type Page =
  | "GitDeck"
  | "Discover"
  | "Saved searches"
  | "Plugin Library"
  | "Plugin"
  | "Updates"
  | "Settings"
  | "Downloads"
  | "Link plugin";
type Row = {
  preview?: boolean;
  channel?: Channel;
  paused?: boolean;
  name: string;
  version: string;
  repo: string;
  status?: string;
  tag?: string;
};
type Asset = { id: number; file: string; size: number };
type Release = { published?: string | null; preview?: boolean; repo: string; tag: string; files: Asset[] };
type Preview = Row & {
  notes?: string;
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

type Preferences = {
  hours: number;
  notify: boolean;
  last: number;
  retry: number;
};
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
      subscribers.forEach((listener) => listener(scan));
      const alerts = scan.alerts;
      if (!alerts.length) return;
      toaster.toast({
        title:
          alerts.length === 1
            ? "GitDeck • Update available"
            : "GitDeck • " + alerts.length + " new updates",
        body:
          alerts
            .slice(0, 2)
            .map((a) => a.name + " " + a.tag)
            .join(", ") +
          (alerts.length > 2 ? " and " + (alerts.length - 2) + " more" : ""),
        playSound: false,
        showToast: true,
      });
      await rpc("ack", { keys: alerts.map((a) => a.key) });
    } catch (error) {
      console.warn("GitDeck background check failed", error);
    } finally {
      running = false;
    }
  }
  const timer = window.setInterval(tick, 60_000);
  return () => {
    stopped = true;
    closeReader();
    window.clearInterval(timer);
    stopObserving();
    subscribers.clear();
  };
}

// Private Loader interface. All changes go through Loader, never direct file edits.
function native(action: "install" | "uninstall" | "batch") {
  const backend = (
    window as unknown as {
      DeckyBackend?: {
        callable: (name: string) => (...args: unknown[]) => Promise<void>;
      };
    }
  ).DeckyBackend;
  if (!backend?.callable)
    throw Error("This Decky build lacks the required installer interface.");
  return backend.callable(
    action === "batch"
      ? "utilities/install_plugins"
      : "utilities/" + action + "_plugin",
  );
}

type Cleanup = "install" | "update" | "cancel" | "backup";
type Cache = {
  size: number;
  count: number;
  protected: number;
  policy: Record<Cleanup, boolean>;
};
type PromptListener = (
  name: string,
  version: string,
  id: string,
  digest: string,
) => void;
type InstallRequest = {
  artifact: string;
  name: string;
  version: string;
  hash: string;
  install_type: number;
};
type BatchListener = (id: string, requests: InstallRequest[]) => void;
type Batch = { ready: Preview[]; skipped: string[] };
type Router = {
  call: (...args: unknown[]) => Promise<unknown>;
  addEventListener: (
    event: string,
    listener: PromptListener | BatchListener,
  ) => void;
  removeEventListener: (
    event: string,
    listener: PromptListener | BatchListener,
  ) => void;
};

const prompts = new Map<string, string[]>();
const batchNames = new Map<string, string[]>();
const batchListeners = new Set<(summary: string) => void>();
const groups = new Set<InstallRequest[]>();
const waiting = new Map<string, unknown[]>();
const cacheListeners = new Set<() => void>();
let detach: (() => void) | undefined;
function stopObserving() {
  groups.clear();
  batchNames.clear();
  waiting.clear();
  prompts.clear();
  const remove = detach;
  detach = undefined;
  remove?.();
}

function observeInstall(args: unknown[], batch?: InstallRequest[]) {
  const backend = (window as unknown as { DeckyBackend?: Router }).DeckyBackend;
  if (
    !backend?.addEventListener ||
    !backend.call ||
    !backend.removeEventListener
  )
    return;
  if (batch) groups.add(batch);
  else waiting.set(String(args[3]), args);
  if (detach) return;
  const event = "loader/add_plugin_install_prompt";
  const prompt: PromptListener = (name, version, id, digest) => {
    const request = waiting.get(digest);
    if (request && request[1] === name && request[2] === version) {
      waiting.delete(digest);
      prompts.set(id, [digest]);
    }
  };
  const groupEvent = "loader/add_multiple_plugins_install_prompt";
  const groupPrompt: BatchListener = (id, requests) => {
    for (const group of groups) {
      if (
        group.length !== requests.length ||
        !group.every(
          (item, i) =>
            item.hash === requests[i].hash &&
            item.name === requests[i].name &&
            item.version === requests[i].version &&
            item.artifact === requests[i].artifact,
        )
      )
        continue;
      groups.delete(group);
      batchNames.set(
        id,
        group.map((item) => item.name),
      );
      prompts.set(
        id,
        group.map((item) => item.hash),
      );
      break;
    }
  };
  // Decky dispatches a prompt before it consumes the ZIP. Observe only the
  // matching modal's resolved call and always return Decky's original promise.
  const patch = afterPatch(backend, "call", ([route, id], result) => {
    const digests = prompts.get(id);
    const cancel = route === "utilities/cancel_plugin_install";
    if (digests && (cancel || route === "utilities/confirm_plugin_install")) {
      prompts.delete(id);
      const names = batchNames.get(id);
      batchNames.delete(id);
      const settle = (outcome: string) =>
        Promise.all(
          digests.map((digest) => rpc<boolean>("settle", { digest, outcome })),
        );
      void Promise.resolve(result)
        .then(
          () => settle(cancel ? "cancel" : "confirmed"),
          () => settle("unknown"),
        )
        .then((results) => {
          cacheListeners.forEach((fn) => fn());
          if (names) {
            const unverified = names.filter((_, index) => !results[index]);
            const summary = cancel
              ? "Plugin updates cancelled."
              : "Verified " +
                (names.length - unverified.length) +
                " of " +
                names.length +
                " updates." +
                (unverified.length
                  ? " Check individually: " + unverified.join(", ")
                  : "");
            batchListeners.forEach((fn) => fn(summary));
          }
        })
        .catch((error) => console.warn("GitDeck cleanup deferred", error));
      if (!prompts.size && !waiting.size && !groups.size)
        queueMicrotask(() => {
          if (!prompts.size && !waiting.size && !groups.size) stopObserving();
        });
    }
    return result;
  });
  detach = () => {
    backend.removeEventListener(groupEvent, groupPrompt);
    backend.removeEventListener(event, prompt);
    patch.unpatch();
  };
  backend.addEventListener(groupEvent, groupPrompt);
  backend.addEventListener(event, prompt);
}

async function submit(
  install: (...args: unknown[]) => Promise<void>,
  args: unknown[],
  batch?: InstallRequest[],
) {
  try {
    observeInstall(args, batch);
  } catch (error) {
    console.warn("GitDeck will reconcile downloads on restart", error);
  }
  try {
    await install(...args);
  } catch (error) {
    // A transport failure does not prove that Loader discarded its request.
    if (batch) groups.delete(batch);
    else waiting.delete(String(args[3]));
    if (!prompts.size && !waiting.size && !groups.size) stopObserving();
    throw error;
  }
}

const searchStyles = `
  .gitdeck-search-row, .gitdeck-search-row * {
    box-sizing: border-box;
    min-width: 0;
    max-width: 100%;
  }
  .gitdeck-search-row { width: 100%; }
  .gitdeck-search-row :is(button, [role="button"], .DialogButton) {
    height: auto !important;
    max-height: none !important;
    min-height: 40px;
    white-space: normal !important;
  }
  .gitdeck-search-label {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 5px 0;
    text-align: left;
  }
  .gitdeck-search-label svg { flex: 0 0 24px; }
  .gitdeck-search-copy, .gitdeck-search-copy > span {
    display: block;
    white-space: normal !important;
    overflow-wrap: anywhere;
    line-height: 1.3;
    font-size: 15px;
    font-weight: 600;
  }
  .gitdeck-search-copy > span {
    margin-top: 2px;
    font-size: 13px;
    font-weight: 400;
    opacity: .85;
  }
`;

const searchIcons = {
  save: ["#71e8b4", "M12 6v12M6 12h12"],
  saved: ["#86ceff", "M7 5h10v14l-5-3-5 3Z"],
  remove: ["#ff9898", "M5 7h14M10 4h4M7 7l1 12h8l1-12M10 10v6M14 10v6"],
  done: ["#71e8b4", "M5 12l5 5 9-10"],
};

type SearchResult = {
  repo: string;
  stars: number | null;
  archived: boolean | null;
  published?: string | null;
};

function releaseDate(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Release date unavailable";
  return "Latest stable " + new Date(value).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
}

function repoStats(item: SearchResult) {
  return [
    item.stars == null ? "" : item.stars.toLocaleString("en-US") + (item.stars === 1 ? " star" : " stars"),
    item.published === undefined ? "" : releaseDate(item.published),
  ].filter(Boolean).join(" • ");
}

function searchRow(
  label: string,
  kind: keyof typeof searchIcons | "repo" | "text",
  click: () => void,
  disabled: boolean,
  caption?: string,
  result?: SearchResult,
  focus?: (item?: SearchResult) => void,
) {
  const icon = kind === "repo" || kind === "text" ? null : searchIcons[kind];
  const [owner, name] = kind === "repo" ? label.split("/") : [];
  return (
    <PanelSectionRow key={kind + ":" + label}>
      <div className="gitdeck-search-row"
        {...(focus && {
          onFocusCapture: () => focus(result),
          onBlurCapture: () => focus(),
          onMouseEnter: () => focus(result),
          onMouseLeave: () => focus(),
        })}
      >
        <ButtonItem layout="below" disabled={disabled} onClick={click}>
          <span className="gitdeck-search-label" aria-label={label}>
            {icon && (
              <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24">
                <rect width="24" height="24" rx="6" fill={icon[0]} />
                <path d={icon[1]} fill="none" stroke="#102435" strokeWidth="2"
                  strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            <span className="gitdeck-search-copy">
              {name || (kind === "save" ? "Save search" : label)}
              {owner && <span>by {owner}</span>}
              {result?.archived && (
                <span><strong style={{ background: "#ffcf80", color: "#302008", padding: "1px 5px", borderRadius: 4 }}>Archived</strong></span>
              )}
              {caption && <span>{caption}</span>}
            </span>
          </span>
        </ButtonItem>
      </div>
    </PanelSectionRow>
  );
}

function Panel() {
  const [cache, setCache] = useState<Cache>();
  const [confirmClear, setConfirmClear] = useState(false);
  function updateCache() {
    void rpc<Cache>("downloads")
      .then((next) => setCache((current) => (current ? next : current)))
      .catch(console.warn);
  }
  function settingSwitch(
    label: string,
    checked: boolean,
    onChange: (checked: boolean) => void,
    description?: string,
  ) {
    return (
      <PanelSectionRow key={label}>
        <ToggleField
          label={label}
          checked={checked}
          disabled={!!busy}
          onChange={onChange}
          description={description}
        />
      </PanelSectionRow>
    );
  }
  function cacheToggle(key: Cleanup, label: string) {
    if (!cache) return null;
    return settingSwitch(label, cache.policy[key], (checked) =>
      run("Saving…", async () => {
        setCache(await rpc<Cache>("downloads", { [key]: checked }));
      }),
    );
  }
  const [prefs, setPrefs] = useState<Preferences>();
  const [page, setPage] = useState<Page>("GitDeck");
  const [selection, setSelection] = useState("");
  const [initialScan, setInitialScan] = useState(false);
  const [partial, setPartial] = useState(false);
  const [channel, setChannel] = useState<Channel>("stable");
  const [own, setOwn] = useState<SelfUpdate>();
  const [rows, setRows] = useState<Row[]>([]);
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");
  const [bookmarks, setBookmarks] = useState<string[] | null>([]);
  const [removing, setRemoving] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const dateTimer = useRef<number | undefined>(undefined);
  const loadingDates = useRef(new Set<string>());
  function focusResult(item?: SearchResult) {
    window.clearTimeout(dateTimer.current);
    if (!item || busy || item.published !== undefined) return;
    dateTimer.current = window.setTimeout(() => {
      if (loadingDates.current.has(item.repo)) return;
      loadingDates.current.add(item.repo);
      void rpc<string | null>("release_date", { repo: item.repo })
        .then((published) => setResults((rows) => rows.map((row) =>
          row === item ? { ...row, published } : row,
        )))
        .catch(() => { /* Metadata is optional. Opening the result can retry. */ })
        .finally(() => loadingDates.current.delete(item.repo));
    }, 450);
  }
  const [release, setRelease] = useState<Release>();
  const [preview, setPreview] = useState<Preview>();
  const [target, setTarget] = useState("");
  const [remove, setRemove] = useState<Row>();
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [consent, setConsent] = useState<
    "loading" | "review" | "declined" | "accepted"
  >("loading");
  const [agree, setAgree] = useState(false);
  const [batch, setBatch] = useState<Batch>();
  const [selfReview, setSelfReview] = useState<SelfUpdate>();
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
  const searching = useRef(false);
  async function search(value: string) {
    if (busy || searching.current || !value.trim()) return;
    focusResult();
    searching.current = true;
    try {
      await run("Searching…", async () => {
        setQuery(value.trim());
        setSearched("");
        setResults([]);
        const repos = await rpc<SearchResult[]>("search", { query: value.trim() });
        setResults(repos);
        setSearched(value.trim());
      });
    } finally {
      searching.current = false;
    }
  }
  function changeBookmark(value: string, remove: boolean) {
    return run(remove ? "Removing…" : "Saving…", async () => {
      const next = await rpc<string[]>(remove ? "remove_search" : "save_search", {
        query: value,
      });
      setBookmarks(next);
      if (!next.length) setRemoving(false);
    });
  }
  function home() {
    focusResult();
    setSearched("");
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
    applyScan(await rpc<Scan>("scan", { force }));
  }
  async function checkSelf(force: boolean, choice: Channel) {
    setOwn(undefined);
    setChannel(await rpc<Channel>("self_channel", { channel: choice }));
    try {
      setOwn(await rpc<SelfUpdate>("self_check", { force }));
    } catch (error) {
      setOwn({
        version: installedVersion,
        status: "Update check failed. " + String(error),
      });
    }
    setPrefs(await rpc<Preferences>("preferences"));
  }
  function configure(change: Partial<Preferences>) {
    return run("Saving settings…", async () => {
      setPrefs(await rpc<Preferences>("preferences", change));
    });
  }
  async function checkTerms(accept = false) {
    if (accept && !agree) return;
    await run(accept ? "Saving acceptance…" : "", async () => {
      if (accept) {
        const saved = await rpc<boolean>("accept_terms", {
          document: termsDocument,
          agree: true,
        });
        if (!saved)
          throw Error("Could not verify local acceptance. Check the system clock.");
      }
      const panel = await rpc<(Pick<Scan, "channel" | "settings"> & { bookmarks: string[] | null }) | null>(
        "panel", { document: termsDocument },
      );
      if (!panel) {
        setConsent("review");
        return;
      }
      setBookmarks(panel.bookmarks);
      setChannel(panel.channel);
      setPrefs(panel.settings);
      setConsent("accepted");
      setInitialScan(true);
      void refresh()
        .catch((error) => {
          setPartial(true);
          setMessage(String(error));
        })
        .finally(() => setInitialScan(false));
    });
  }
  useEffect(() => {
    subscribers.add(applyScan);
    const completed = (summary: string) => {
      setMessage(summary);
      void refresh().catch(console.warn);
    };
    batchListeners.add(completed);
    void checkTerms();
    return () => {
      window.clearTimeout(dateTimer.current);
      subscribers.delete(applyScan);
      batchListeners.delete(completed);
    };
  }, []);
  useEffect(() => {
    if (page !== "Downloads") return;
    cacheListeners.add(updateCache);
    return () => {
      cacheListeners.delete(updateCache);
    };
  }, [page]);
  useEffect(() => {
    if (!preview) return;
    const digest = preview.digest;
    return () => {
      void rpc("abandon", { digest }).catch(console.warn);
    };
  }, [preview?.digest]);
  async function prepare(rel: Release, asset: Asset, expected: string) {
    setPreview(
      await rpc<Preview>("prepare", { repo: rel.repo, id: asset.id, expected }),
    );
  }
  async function choose(repo: string, expected: string) {
    focusResult();
    const rel = await rpc<Release>("release", { repo, expected });
    if (!rel.preview && results.length) {
      setResults((rows) => rows.map((row) =>
        row.repo === repo ? { ...row, published: rel.published ?? null } : row,
      ));
    }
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
  const searchButton = (
    label: string,
    kind: Parameters<typeof searchRow>[1],
    click: () => void,
    caption?: string,
  ) => searchRow(label, kind, click, !!busy, caption);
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
  const linked = rows.filter((row) => row.repo);
  const current = linked.find((row) => row.name === selection);
  const pending = linked.filter(
    (row) => !row.paused && row.status === "Update available",
  );
  const count = pending.length + (own?.asset ? 1 : 0);
  const detail = Boolean(release || preview || remove);
  useEffect(() => {
    if (!batch) return;
    return () => {
      for (const item of batch.ready)
        void rpc("abandon", { digest: item.digest }).catch(console.warn);
    };
  }, [batch]);
  function reviewAll() {
    return run("Preparing updates…", async () => {
      const review: Batch = { ready: [], skipped: [] };
      for (const [index, row] of pending.entries()) {
        setBusy(
          "Checking " +
            (index + 1) +
            " of " +
            pending.length +
            " • " +
            row.name,
        );
        try {
          review.ready.push(
            await rpc<Preview>("prepare_update", { name: row.name }),
          );
        } catch (error) {
          review.skipped.push(row.name + " • " + String(error));
        }
      }
      setBatch(review);
    });
  }
  function go(next: Page) {
    home();
    setConfirmClear(false);
    setPage(next);
  }
  function back() {
    if (busy) return;
    if (batch) {
      setBatch(undefined);
      setMessage("");
      return;
    }
    if (selfReview) return setSelfReview(undefined);
    if (remove) return setRemove(undefined);
    if (preview || release) {
      // The preview effect releases this ZIP on change or unmount.
      setPreview(undefined);
      setMessage("");
      if (!preview || release?.files.length === 1) {
        setRelease(undefined);
        if (page !== "Link plugin") setTarget("");
      }
      return;
    }
    if (page === "Link plugin" && target) return home();
    if (page === "Saved searches") {
      if (removing) return setRemoving(false);
      setMessage("");
      return setPage("Discover");
    }
    if (page === "Discover" && searched) return home();
    go(
      page === "Downloads"
        ? "Settings"
        : page === "Link plugin" || page === "Plugin"
          ? "Plugin Library"
          : "GitDeck",
    );
  }
  const choices = [
    { data: "stable", label: "Stable only" },
    { data: "preview", label: "Stable + prereleases" },
  ];
  function channelMenu(
    label: string,
    selected: Channel,
    change: (choice: Channel) => void,
  ) {
    return (
      <>
        <PanelSectionRow>
          <DropdownItem
            label={label}
            layout="below"
            selectedOption={selected}
            rgOptions={choices}
            disabled={!!busy}
            onChange={(option) => change(option.data)}
          />
        </PanelSectionRow>
        {selected === "preview" && note(previewWarning)}
      </>
    );
  }
  function setPlugin(row: Row, patch: { channel?: Channel; paused?: boolean }) {
    return run("Saving plugin settings…", async () => {
      await rpc("plugin_preferences", {
        name: row.name,
        repo: row.repo,
        ...patch,
      });
      await refresh();
    });
  }
  function githubLink(label: string, path: string) {
    const url = "https://github.com/" + path;
    return button(label, () => {
      try {
        Navigation.NavigateToExternalWeb(url);
      } catch {
        setMessage("Open " + url);
      }
    });
  }
  function changelog(repo: string, tag?: string, notes?: string) {
    // Show publisher text only. Never render HTML or follow links in the body.
    const preview = Array.from(notes?.slice(0, 1202) ?? "");
    const excerpt = preview.slice(0, 600).join("") + (preview.length > 600 ? "…" : "");
    const text = excerpt
      .replace(/^#{1,6} +/gm, "")
      .replace(/^[-*] +/gm, "• ")
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .trim();
    return (
      <>
        <PanelSectionRow>
          <div style={{ fontSize: 14, overflowWrap: "anywhere" }}>
            <strong>Changelog</strong>
            <div style={{ whiteSpace: "pre-line", lineHeight: 1.45, marginTop: 4 }}>
              {text || "No release notes provided."}
            </div>
          </div>
        </PanelSectionRow>
        {notes?.trim() && button("Read full changelog", () =>
          openChangelog({ repo, tag, notes }),
        )}
        {githubLink(
          "View release on GitHub",
          repo + "/releases" + (tag ? "/tag/" + encodeURIComponent(tag) : ""),
        )}
      </>
    );
  }
  const selectedResult = results.find((item) => item.repo === release?.repo);
  const title =
    consent !== "accepted"
      ? "Welcome to GitDeck"
      : batch
        ? "Review plugin updates"
        : selfReview
          ? "Review GitDeck update"
          : remove
            ? "Confirm removal"
            : preview
              ? "Review package"
              : release
                ? "Release files"
                : page === "Plugin"
                  ? selection
                  : page;
  const canBack = page !== "GitDeck";
  return (
    <Focusable
      flow-children="vertical"
      onCancel={(event) => {
        if (canBack) {
          event.stopPropagation();
          event.preventDefault();
          back();
        }
      }}
    >
      <style>{searchStyles}</style>
      <PanelSection title={title === "GitDeck" ? undefined : title}>
        {canBack && (
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              disabled={!!busy}
              onClick={back}
              bottomSeparator="thick"
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  fontWeight: 700,
                }}
              >
                <svg
                  aria-hidden="true"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                >
                  <circle
                    cx="12"
                    cy="12"
                    r="11"
                    fill="#71ddff"
                    stroke="#12435e"
                  />
                  <path
                    d="M12 6.5 L6.5 12 L12 17.5 M7 12 H18"
                    stroke="#092c42"
                    strokeWidth="2.4"
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                Back
              </span>
            </ButtonItem>
          </PanelSectionRow>
        )}
        {(busy || message) && note(busy || message)}
        {consent !== "accepted" ? (
          <>
            {consent === "loading" ? (
              !busy && message && button("Retry", () => checkTerms())
            ) : consent === "declined" ? (
              <>
                {note(
                  "GitDeck is inactive. No searches, installs or update checks will run.",
                )}
                {button("Review terms", () => setConsent("review"))}
              </>
            ) : (
              <>
                {note(risks)}
                {button("Read Disclaimer & Terms", openTerms)}
                <PanelSectionRow>
                  <ToggleField
                    label="I agree to the terms"
                    description="I have read the disclaimer and terms and understand the risks of third-party software."
                    disabled={!!busy}
                    checked={agree}
                    onChange={setAgree}
                  />
                </PanelSectionRow>
                <PanelSectionRow>
                  <ButtonItem
                    layout="below"
                    disabled={!agree || !!busy}
                    onClick={() => checkTerms(true)}
                  >
                    Accept and Continue
                  </ButtonItem>
                </PanelSectionRow>
                {button("Decline", () => {
                  setAgree(false);
                  setConsent("declined");
                  setMessage("");
                })}
              </>
            )}
          </>
        ) : batch ? (
          <>
            {note(
              batch.ready.length +
                " ready • " +
                batch.skipped.length +
                " skipped. GitDeck updates separately.",
            )}
            {batch.skipped.map((reason) => (
              <div key={reason}>{note(reason)}</div>
            ))}
            {batch.ready.map((item) => (
              <div key={item.digest}>
                {note(
                  item.name +
                    " • " +
                    item.current +
                    " → " +
                    item.version +
                    "\n" +
                    item.repo +
                    " • " +
                    item.tag +
                    (item.preview ? " • Prerelease" : " • Stable") +
                    "\n" +
                    item.file +
                    (item.verified
                      ? " • SHA-256 matched"
                      : " • No upstream checksum") +
                    (item.root ? "\nRequests root access" : ""),
                )}
                {changelog(item.repo, item.tag, item.notes)}
              </div>
            ))}
            {batch.ready.length > 0 &&
              note(
                "Updates may introduce new security or compatibility risks. " +
                  risks +
                  " Checksums do not prove safety.",
              )}
            {batch.ready.some((item) => item.preview) && note(previewWarning)}
            {button("Cancel", back)}
            {batch.ready.length > 0 &&
              button("Confirm updates (" + batch.ready.length + ")", () =>
                run("Opening Decky…", async () => {
                  const install = native("batch");
                  const requests = await rpc<InstallRequest[]>("update_all", {
                    confirmed: true,
                    digests: batch.ready.map((item) => item.digest),
                  });
                  setBatch(undefined);
                  await submit(install, [requests], requests);
                  setMessage(
                    "Confirm in Decky. Check for updates again when installation finishes.",
                  );
                }),
              )}
          </>
        ) : selfReview ? (
          <>
            {note(
              "GitDeck • CommitRegretRepeat/GitDeck\n" +
                selfReview.version +
                " → " +
                selfReview.tag +
                (selfReview.preview ? " • Prerelease" : " • Stable"),
            )}
            {changelog("CommitRegretRepeat/GitDeck", selfReview.tag, selfReview.notes)}
            {note(
              "Updating GitDeck replaces its code and can introduce security or compatibility problems. Back up your settings first.",
            )}
            {selfReview.preview && note(previewWarning)}
            {button("Cancel", back)}
            {button("Confirm GitDeck update", () =>
              run("Verifying GitDeck…", async () => {
                const install = native("install");
                const args = await rpc<unknown[]>("self_install", {
                  confirmed: true,
                  tag: selfReview.tag,
                  digest: selfReview.asset?.digest,
                });
                await submit(install, args);
                setSelfReview(undefined);
                setMessage(
                  "Confirm in Decky. Reopen GitDeck after it reloads to verify the version.",
                );
              }),
            )}
          </>
        ) : page === "Saved searches" ? (
          <>
            {!bookmarks
              ? note("Could not read saved-searches.json. Your searches have not been overwritten.")
              : !bookmarks.length
                ? note("No saved searches yet. Search in Discover and select + Save search below the results.")
                : (
                  <>
                    {searchButton(
                      removing ? "Done" : "Remove saved searches",
                      removing ? "done" : "remove",
                      () => setRemoving(!removing),
                    )}
                    {bookmarks.map((value) =>
                      removing
                        ? searchButton("Remove • " + value, "remove", () => changeBookmark(value, true))
                        : searchButton(value, "text", () => {
                            setPage("Discover");
                            void search(value);
                          }),
                    )}
                  </>
                )}
          </>
        ) : detail ||
          page === "Discover" ||
          (page === "Link plugin" && target) ? (
          <>
            {selectedResult?.archived && note("Archived repository • This repository is read-only.")}
            {selectedResult && note(repoStats(selectedResult))}
            {preview ? (
              <>
                {preview.current && linked.some((row) => row.name === preview.name) ? (
                  <>
                    {note(
                      preview.name + " • " + preview.tag +
                        (preview.preview ? " • Prerelease" : " • Stable") +
                        "\n" + preview.repo + " • " + preview.file,
                    )}
                    {changelog(preview.repo, preview.tag, preview.notes)}
                  </>
                ) : (
                  <>
                    {note(
                      (preview.preview ? "Prerelease • " : "Stable • ") +
                        preview.name + "\nOwner • " + preview.repo.split("/")[0] +
                        "\n" + preview.repo + " • " + preview.tag + "\n" + preview.file,
                    )}
                    {note(
                      "Unverified third-party software. " +
                        risks +
                        " A matching checksum does not prove safety.",
                    )}
                    {githubLink("View Repository", preview.repo)}
                  </>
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
                {preview.current &&
                  note(
                    "Replacing this plugin may introduce new security or compatibility risks and change its data, even if you trusted the previous release.",
                  )}
                {preview.preview && note(previewWarning)}
                {button("Cancel", back)}
                {preview.current &&
                  !linked.some((r) => r.name === preview.name) &&
                  button("Track without installing", () =>
                    run("Saving source…", async () => {
                      await rpc("link", { digest: preview.digest });
                      setPage("Plugin");
                      setSelection(preview.name);
                      home();
                      await refresh();
                    }),
                  )}
                {button(
                  preview.current ? "Confirm replacement" : "Install Anyway",
                  () =>
                    run("Opening Decky…", async () => {
                      const install = native("install");
                      const args = await rpc<unknown[]>("install", {
                        confirmed: true,
                        digest: preview.digest,
                      });
                      await submit(install, args);
                      home();
                      setMessage(
                        "After Decky finishes, open Updates and check again.",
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
                {button("Cancel", home)}
                {button("Confirm uninstall", () =>
                  run("Removing plugin…", async () => {
                    await native("uninstall")(remove.name);
                    const inventory = await rpc<Row[]>("inventory");
                    if (inventory.some((r) => r.name === remove.name))
                      throw Error("Plugin is still installed.");
                    await rpc("unlink", { name: remove.name });
                    go("Plugin Library");
                    await refresh();
                  }),
                )}
              </>
            ) : release ? (
              <>
                {note(
                  (release.preview ? "PRERELEASE • " : "") +
                    release.repo +
                    " • " +
                    release.tag,
                )}
                {!release.files.length &&
                  note(
                    "This release has no packaged ZIP. Source archives are unsupported.",
                  )}
                {release.files.map((a) =>
                  searchButton(
                    a.file,
                    "text",
                    () =>
                      run("Checking ZIP…", () => prepare(release, a, target)),
                    (a.size / 1048576).toFixed(1) + " MiB",
                  ),
                )}
              </>
            ) : (
              <>
                {target && note("Match the installed copy of " + target)}
                <PanelSectionRow>
                  <form
                    role="search"
                    style={{ width: "100%", margin: 0 }}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void search(query);
                    }}
                    onKeyDownCapture={(event) => {
                      const input = event.target as HTMLInputElement;
                      if (
                        event.key !== "Enter" ||
                        event.nativeEvent.isComposing ||
                        event.keyCode === 229 ||
                        input.tagName !== "INPUT"
                      ) return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (!event.repeat) void search(input.value);
                    }}
                  >
                    <TextField
                      value={query}
                      disabled={!!busy}
                      placeholder="Name or owner/repo"
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </form>
                </PanelSectionRow>
                {button("Search GitHub", () => search(query))}

                {page === "Discover" && searchButton("Saved searches", "saved", () => {
                  setMessage("");
                  focusResult();
                  setPage("Saved searches");
                })}
                {searched && !results.length && note("No results. Try owner/repo.")}
                {results.map((item) =>
                  searchRow(
                    item.repo, "repo",
                    () => run("Checking release…", () => choose(item.repo, target)),
                    !!busy, repoStats(item), item, focusResult,
                  ),
                )}
                {page === "Discover" && searched && (
                  bookmarks?.some((q) => q.toLowerCase() === searched.toLowerCase())
                    ? note("Saved search • " + searched)
                    : searchButton("+ Save search", "save", () => changeBookmark(searched, false), searched)
                )}
              </>
            )}
          </>
        ) : page === "GitDeck" ? (
          <>
            {button("Discover", () => go("Discover"))}
            {button(
              "Plugin Library",
              () => go("Plugin Library"),
              initialScan ? "Loading…" : linked.length + " linked",
            )}
            {button(
              "Updates",
              () => go("Updates"),
              initialScan ? "Checking for updates…" : count + " pending" + (partial ? " • Incomplete check" : ""),
            )}
            {button("Settings", () => go("Settings"))}
            <PanelSectionRow>
              <ButtonItem layout="below" disabled={!!busy} onClick={openTerms}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    fontWeight: 700,
                  }}
                >
                  <svg
                    aria-hidden="true"
                    width="19"
                    height="19"
                    viewBox="0 0 24 24"
                  >
                    <path
                      d="M12 2 L23 22 H1 Z"
                      fill="#ffca63"
                      stroke="#593700"
                    />
                    <path
                      d="M12 9 V14 M12 17 V18"
                      stroke="#302000"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                  </svg>
                  Disclaimer &amp; Terms
                </span>
              </ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
              <div
                style={{
                  width: "100%",
                  textAlign: "center",
                  fontSize: 13,
                  fontWeight: 600,
                  letterSpacing: "0.08em",
                  opacity: 0.75,
                  padding: "6px 0",
                }}
              >
                {"GITDECK " + installedVersion}
              </div>
            </PanelSectionRow>
          </>
        ) : page === "Plugin Library" ? (
          <>
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                bottomSeparator="thick"
                disabled={!!busy}
                onClick={() => go("Link plugin")}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    fontWeight: 700,
                  }}
                >
                  <svg
                    aria-hidden="true"
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                  >
                    <circle
                      cx="12"
                      cy="12"
                      r="11"
                      fill="#65edbd"
                      stroke="#14533f"
                    />
                    <path
                      d="M12 6.5 V17.5 M6.5 12 H17.5"
                      stroke="#073729"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                  </svg>
                  Link installed plugin
                </span>
              </ButtonItem>
            </PanelSectionRow>
            {initialScan && note("Loading plugins…")}
            {!initialScan && !linked.length &&
              note(
                "No linked plugins yet. Install one in Discover or link an existing copy.",
              )}
            {linked.map((row) =>
              button(
                row.name,
                () => {
                  setSelection(row.name);
                  go("Plugin");
                },
                row.version + (row.paused ? " • Tracking paused" : ""),
              ),
            )}
          </>
        ) : page === "Plugin" ? (
          current ? (
            <>
              {note(
                current.name +
                  " • " +
                  current.version +
                  "\n" +
                  current.repo +
                  "\n" +
                  (current.status || "Checking…") +
                  (current.tag ? " • " + current.tag : "") +
                  (current.preview ? " • Prerelease" : ""),
              )}
              {channelMenu(
                "Plugin update channel",
                current.channel || "stable",
                (choice) => setPlugin(current, { channel: choice }),
              )}
              {button("View release", () =>
                run("Checking release…", () =>
                  choose(current.repo, current.name),
                ),
              )}
              {settingSwitch(
                "Track updates",
                !current.paused,
                (checked) => setPlugin(current, { paused: !checked }),
              )}
              {button("Uninstall…", () => setRemove(current))}
              {button(
                "Unlink repository",
                () =>
                  run("Unlinking…", async () => {
                    await rpc("unlink", { name: current.name });
                    go("Plugin Library");
                    await refresh();
                  }),
                "Keeps the plugin installed.",
              )}
            </>
          ) : (
            note("This plugin is no longer linked.")
          )
        ) : page === "Link plugin" ? (
          <>
            {initialScan && note("Loading plugins…")}
            {!initialScan && !rows.some((row) => !row.repo) &&
              note("No unlinked plugins found.")}
            {rows
              .filter((row) => !row.repo)
              .map((row) =>
                button(
                  row.name,
                  () => {
                    setTarget(row.name);
                    setQuery(row.name);
                  },
                  "Installed " + row.version,
                ),
              )}
          </>
        ) : page === "Updates" ? (
          <>
            {initialScan ? note("Checking for updates…") : button("Check for updates", () =>
              run("Refreshing…", () => refresh(true)),
            )}
            {pending.length > 0 &&
              button(
                "Update all",
                reviewAll,
                pending.length +
                  " plugin update" +
                  (pending.length === 1 ? "" : "s") +
                  " • Review before installing",
              )}
            {prefs &&
              note(
                prefs.last
                  ? "Last successful check • " +
                      new Date(prefs.last * 1000).toLocaleString()
                  : "No successful check yet",
              )}
            {prefs && prefs.retry * 1000 > Date.now()
              ? note(
                  "GitHub limit • Retry after " +
                    new Date(prefs.retry * 1000).toLocaleTimeString(),
                )
              : partial &&
                note("Some checks failed. The update count may be incomplete.")}
            {own?.asset && (
              <>
                <PanelSectionRow>
                  <div
                    style={{
                      padding: "12px",
                      background: "#103e54",
                      borderLeft: "4px solid #5ee3ff",
                      borderRadius: 4,
                    }}
                  >
                    <strong style={{ color: "#8be9ff" }}>
                      GitDeck • Self-update
                    </strong>
                    <div style={{ fontSize: 15, marginTop: 5 }}>
                      {own.version} → {own.tag}
                      {own.preview ? " • Prerelease" : ""}
                    </div>
                  </div>
                </PanelSectionRow>

                {button("Update GitDeck", () => setSelfReview(own))}
              </>
            )}
            {!own?.asset &&
              own &&
              note("GitDeck " + own.version + " • " + own.status)}
            {!initialScan && !count && !partial && !busy && note("No pending updates.")}
            {pending.length > 0 && note("Plugin updates • " + pending.length)}
            {pending.map((row) => (
              <PanelSectionRow key={row.name}>
                <ButtonItem
                  layout="below"
                  disabled={!!busy}
                  description={
                    row.version +
                    " → " +
                    row.tag +
                    (row.preview ? " • Prerelease" : "")
                  }
                  onClick={() =>
                    run("Checking release…", () => choose(row.repo, row.name))
                  }
                >
                  {row.name}
                </ButtonItem>
              </PanelSectionRow>
            ))}
          </>
        ) : page === "Settings" && prefs ? (
          <>
            {button("Download settings", () =>
              run("Reading cache…", async () => {
                setCache(await rpc<Cache>("downloads"));
                go("Downloads");
              }),
            )}
            {note(
              "Background checks look for updates. Nothing installs automatically.",
            )}
            {channelMenu("GitDeck update channel", channel, (choice) =>
              run("Checking GitDeck…", () => checkSelf(true, choice)),
            )}
            <PanelSectionRow>
              <DropdownItem
                label="Background checks"
                layout="below"
                disabled={!!busy}
                selectedOption={prefs.hours}
                rgOptions={[0, 1, 6, 12, 24].map((data) => ({
                  data,
                  label: data
                    ? "Every " + data + (data === 1 ? " hour" : " hours")
                    : "Off",
                }))}
                onChange={(option) => configure({ hours: option.data })}
              />
            </PanelSectionRow>
            {settingSwitch(
              "Notifications",
              prefs.notify,
              (notify) => configure({ notify }),
              "New updates are grouped in a silent notification.",
            )}
            {prefs.notify &&
              button("Test notification", () =>
                run("Sending test…", async () => {
                  toaster.toast({
                    title: "GitDeck",
                    body: "Test notification • Update alerts are enabled.",
                    showToast: true,
                    playSound: false,
                  });
                }),
              )}
          </>
        ) : page === "Downloads" ? (
          <>
            {cache && (
              <>
                {note(
                  cache.count +
                    " ZIPs • " +
                    (cache.size / 1048576).toFixed(2) +
                    " MiB / 256 MiB" +
                    (cache.protected
                      ? "\n" + cache.protected + " pending • Protected"
                      : ""),
                )}
                {cacheToggle("install", "Delete after install")}
                {cacheToggle("update", "Delete after update")}
                {cacheToggle("cancel", "Delete on cancel")}
                {note(
                  "Weekly cleanup removes unused ZIPs older than 24 hours. Clearing skips pending installs and backups.",
                )}
                {confirmClear ? (
                  <>
                    {button("Keep downloads", () => setConfirmClear(false))}
                    {button("Confirm clear cache", () =>
                      run("Clearing…", async () => {
                        setCache(await rpc<Cache>("clear_cache"));
                        setConfirmClear(false);
                      }),
                    )}
                  </>
                ) : (
                  button("Clear download cache", () => setConfirmClear(true))
                )}
                {cacheToggle("backup", "Keep previous version")}
                {note(
                  "Saves one previous plugin ZIP per plugin in data/GitDeck/backups. Settings and game files are excluded. Restore manually through Decky.",
                )}
              </>
            )}
          </>
        ) : null}
      </PanelSection>
    </Focusable>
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
