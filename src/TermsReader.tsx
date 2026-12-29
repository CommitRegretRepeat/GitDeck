import { Focusable, GamepadButton, ModalRoot, showModal } from "@decky/ui";
import { useEffect, useRef } from "react";

declare const installedVersion: string;
declare const fullNotice: { text: string; heading: boolean }[];
let active: ReturnType<typeof showModal> | undefined;

type Changelog = { repo: string; tag?: string; notes: string };

export function closeReader() {
  active?.Close();
  active = undefined;
}

export function openTerms() {
  openReader();
}

export function openChangelog(changelog: Changelog) {
  openReader(changelog);
}

function openReader(changelog?: Changelog) {
  if (active) return;
  const modal = showModal(<DocumentReader changelog={changelog} />, undefined, {
    strTitle: changelog ? "Changelog" : "GitDeck Disclaimer & Terms",
    bNeverPopOut: true,
    bHideActionIcons: true,
  });
  active = modal;
  void modal.ClosedPromise.then(() => {
    if (active === modal) active = undefined;
  });
}

// SteamClient.Input uses ControllerInputGamepadButton codes, distinct from
// the virtual GamepadButton values delivered by Decky's focus navigation.
const physicalDirections = new Map<number, number>([
  [4, -1], [6, 1], // D-pad up/down
  [20, -1], [21, 1], // Left stick up/down
]);

// Keep publisher content inert. Only style headings, lists and bold markers.
function changelogBlocks(notes: string) {
  const blocks: { text: string; heading: boolean }[] = [];
  let code = false;
  let lines: string[] = [];
  function flush() {
    if (lines.length) blocks.push({ text: lines.join("\n"), heading: false });
    lines = [];
  }
  for (const line of notes.split(/\r?\n/)) {
    if (line.startsWith("```")) {
      code = !code;
      lines.push(line);
    } else if (code) {
      lines.push(line);
    } else if (!line.trim()) {
      flush();
    } else {
      const text = line.replace(/\*\*([^*]+)\*\*/g, "$1");
      if (/^#{1,6} +/.test(text)) {
        flush();
        blocks.push({ text: text.replace(/^#{1,6} +/, ""), heading: true });
      } else {
        lines.push(text.replace(/^( *)[-*] +/, "$1• "));
      }
    }
  }
  flush();
  return blocks;
}

function DocumentReader({ closeModal = closeReader, changelog }: {
  closeModal?: () => void;
  changelog?: Changelog;
}) {
  const title = changelog ? "Changelog" : fullNotice[0].text;
  const surface = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const lastStep = useRef({ direction: 0, time: -Infinity });
  function step(direction: number) {
    const box = reader.current;
    if (!box) return;
    const now = performance.now();
    // The same press can arrive through Steam and Decky in either order.
    if (lastStep.current.direction === direction && now - lastStep.current.time < 55) return;
    lastStep.current = { direction, time: now };
    box.scrollTop += direction * Math.min(84, box.clientHeight / 3);
  }
  function progress() {
    const box = reader.current;
    const indicator = thumb.current;
    if (!box || !indicator || !box.scrollHeight) return;
    const fraction = Math.min(1, box.clientHeight / box.scrollHeight);
    const position =
      box.scrollTop / Math.max(1, box.scrollHeight - box.clientHeight);
    indicator.style.height = fraction * 100 + "%";
    indicator.style.top = position * (1 - fraction) * 100 + "%";
  }
  useEffect(() => {
    const box = reader.current;
    const page = surface.current;
    if (!box || !page) return;

    // Steam can transform and clip its modal, making it the containing
    // block for fixed descendants. Use the browser top layer while keeping
    // the reader in Decky's focus tree. Older clients use the in-flow grid.
    if (typeof page.showPopover === "function") {
      page.setAttribute("popover", "manual");
      try {
        page.showPopover();
      } catch {
        page.removeAttribute("popover");
      }
    }
    progress();
    box.focus({ preventScroll: true });
    const doc = page.ownerDocument;
    const win = doc.defaultView ?? window;
    let held: { index: number; direction: number } | undefined;
    let repeat: number | undefined;
    function stop() {
      win.clearTimeout(repeat);
      held = undefined;
    }
    const reading = () => {
      // Steam may focus the dialog frame instead of the scroller.
      if (!page.isConnected || doc.hidden) return false;
      const rect = box.getBoundingClientRect();
      return page.contains(doc.elementFromPoint(
        rect.left + rect.width / 2, rect.top + rect.height / 2,
      ));
    };
    const virtual = (event: Event) => {
      if (!reading() && !page.contains(event.target as Node)) return;
      const key = (event as CustomEvent).detail?.button;
      if (key === GamepadButton.DIR_UP) move(event, -1);
      if (key === GamepadButton.DIR_DOWN) move(event, 1);
    };
    doc.addEventListener("vgp_onbuttondown", virtual, true);
    win.addEventListener("blur", stop);
    doc.addEventListener("visibilitychange", stop);
    function hold(index: number, direction: number) {
      if (!direction) {
        if (held?.index === index) stop();
        return;
      }
      if (held?.index === index && held.direction === direction) return;
      if (!reading()) return;
      stop();
      held = { index, direction };
      step(direction);
      const advance = () => {
        if (!held || !reading()) return stop();
        step(direction);
        repeat = win.setTimeout(advance, 100);
      };
      repeat = win.setTimeout(advance, 330);
    }

    let subscription: { unregister(): void } | undefined;
    const input = win.SteamClient?.Input ?? window.SteamClient?.Input;
    try {
      subscription = input?.RegisterForControllerStateChanges?.((changes) => {
        for (const state of changes) {
          const { unControllerIndex: index, ulButtons, sLeftStickY: y } = state;
          // Steam's controller state uses a bitmask and signed 16-bit axes.
          const up = (ulButtons & (1 << 8)) !== 0;
          const down = (ulButtons & (1 << 11)) !== 0;
          if (up || down) {
            hold(index, Number(down) - Number(up));
            continue;
          }
          const direction = y > 0 ? -1 : 1;
          const continuing = held?.index === index && held.direction === direction;
          const threshold = continuing ? 8500 : 14500;
          hold(index, Math.abs(y) >= threshold ? direction : 0);
        }
      });
    } catch {
      // Fall back to discrete button messages on older Steam clients.
    }
    if (!subscription) {
      try {
        subscription = input?.RegisterForControllerInputMessages?.((index, button, pressed) => {
          const direction = physicalDirections.get(button);
          if (direction && (pressed || direction === held?.direction)) {
            hold(index, pressed ? direction : 0);
          }
        });
      } catch {
        // Decky virtual input and touch remain available.
      }
    }
    const observer = new ResizeObserver(progress);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => {
      stop();
      doc.removeEventListener("vgp_onbuttondown", virtual, true);
      win.removeEventListener("blur", stop);
      doc.removeEventListener("visibilitychange", stop);
      subscription?.unregister();
      observer.disconnect();
      page.removeAttribute("popover");
    };
  }, []);

  function move(
    event: { preventDefault(): void; stopPropagation(): void },
    direction: number,
  ) {
    event.preventDefault();
    event.stopPropagation();
    step(direction);
  }
  return (
    <ModalRoot
      bAllowFullSize
      bHideCloseIcon
      onCancel={closeModal}
      onEscKeypress={closeModal}
    >
      <div
        ref={surface}
        className="gitdeck-reader"
        role="dialog"
        aria-label={title}
        aria-modal="true"
      >
        <style>{`
          .gitdeck-reader {
            position: relative; display: grid; grid-template-rows: auto minmax(0,1fr) auto;
            box-sizing: border-box; width: min(88vw, 960px); max-width: 100%;
            height: 76vh; flex: 0 0 auto; overflow: hidden; margin: 0; border: 0; padding: 0;
            background: #101c29; color: #e1eaf1; text-align: left; font-size: clamp(16px,2.25vh,22px);
            font-weight: 400; line-height: 1.55; letter-spacing: normal; text-transform: none;
          }
          .gitdeck-reader[popover] {
            position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none;
          }
          .gitdeck-reader header,.gitdeck-reader footer {
            display:flex; align-items:center; justify-content:space-between; gap:12px;
            padding: 12px 5vw; background: #192c3f;
          }
          .gitdeck-reader header { border-bottom: 2px solid #5dd6e9; }
          .gitdeck-reader h1 { margin:0; font-size:1.32em; color:white; }
          .gitdeck-reader h2 { margin:1.2em 0 .4em; color:#8be9ff; font-size:1.18em; }
          .gitdeck-reader p { margin:0 0 .9em; }
          .gitdeck-reader article { width:88%; max-width:70ch; margin:auto; padding:1.4em 0 2em; overflow-wrap:anywhere; }
          .gitdeck-reader .gitdeck-notes { white-space:pre-wrap; }
          .gitdeck-reader .gitdeck-notes aside { margin-bottom:1em; }
          .gitdeck-reader header span { max-width:55%; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
          .gitdeck-reader aside { background:#1d3647; border-left:4px solid #71ddff; padding:.7em 1em; }
          .gitdeck-reader .gitdeck-document { height:100%; overflow-y:auto; overscroll-behavior:contain; touch-action:pan-y; outline:none; scrollbar-width:none; }
          .gitdeck-reader .gitdeck-document::-webkit-scrollbar { display:none; }
          .gitdeck-reader .rail { position:absolute; top:4%; bottom:4%; right:2vw; width:6px; background:#314459; border-radius:6px; pointer-events:none; }
          .gitdeck-reader .rail div { position:absolute; width:100%; background:#77dff5; border-radius:6px; }
          .gitdeck-reader footer { font-size:.9em; color:#c1d6e4; padding-block:6px; }
          .gitdeck-reader button { display:flex; gap:9px; align-items:center; color:white; background:transparent; border:none; font:inherit; font-weight:600; padding:8px; cursor:pointer; }
          .gitdeck-reader button b { color:#152433; background:#e5eef5; border-radius:50%; width:1.6em; text-align:center; }
        `}</style>
        <header>
          <h1>{title}</h1>
          <span>{changelog ? changelog.repo.split("/").pop() : "Version " + installedVersion}</span>
        </header>
        <div style={{ position: "relative", minHeight: 0 }}>
          <Focusable
            ref={reader}
            className="gitdeck-document"
            role="region"
            aria-label={changelog ? "Release notes" : "Disclaimer text"}
            tabIndex={0}
            preferredFocus
            noFocusRing
            onScroll={progress}
            onButtonDown={(event) => {
              const button = event.detail.button;
              if (button === GamepadButton.DIR_UP) move(event, -1);
              if (button === GamepadButton.DIR_DOWN) move(event, 1);
            }}
            onCancel={(event) => {
              event.stopPropagation();
              event.preventDefault();
              closeModal();
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") move(event, 1);
              if (event.key === "ArrowUp") move(event, -1);
            }}
          >
            <article className={changelog ? "gitdeck-notes" : ""}>
              {changelog ? (
                <aside>
                  <strong>{changelog.repo}</strong>
                  {changelog.tag && " • " + changelog.tag}
                </aside>
              ) : (
                <aside>
                  <strong>Uninstalling GitDeck</strong>
                  <br />
                  Uninstalling GitDeck leaves the plugins you installed through it
                  in place. You can uninstall them individually in Decky Loader.
                </aside>
              )}
              {(changelog ? changelogBlocks(changelog.notes) : fullNotice.slice(2))
                .map(({ text, heading }, index) =>
                  heading ? (
                    <h2 key={index}>{text}</h2>
                  ) : (
                    <p key={index}>{text}</p>
                  ),
                )}
            </article>
          </Focusable>
          <div className="rail" aria-hidden="true">
            <div ref={thumb} />
          </div>
        </div>
        <footer>
          <span>D-pad or left stick to scroll</span>
          <button type="button" tabIndex={-1} onClick={closeModal}>
            <b>B</b> Back
          </button>
        </footer>
      </div>
    </ModalRoot>
  );
}
