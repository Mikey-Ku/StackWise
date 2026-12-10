"use client";

import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from "react";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { AnswererMark } from "./AnswererMark";
import { Icon } from "./icons";
import { useTheme } from "./ThemeSwitch";
import { clampTerminalHeight, exitLine, isTerminalToggle, shortPath, tabLabel, TERMINAL_HEIGHT, terminalTheme, type TerminalBridge, type TerminalKind, type TerminalSession } from "./terminal";
import { cx } from "./ui";

/**
 * The terminal pane: a drawer across the bottom of the workspace, in the Mac app only, holding
 * real terminals as tabs: a login shell, or a Claude Code session with StackWise's plugin, in the
 * plan's project folder, beside the canvas. The terminals live in the app's main process
 * (electron/terminal.cjs), so they keep running while the drawer is shut or the page changes;
 * coming back, the pane lists them and replays what they printed.
 */

const HEIGHT_KEY = "stackwise.height.terminal";

export function useTerminalHeight(): [number, (height: number) => void] {
  const [height, setHeight] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(HEIGHT_KEY));
      return clampTerminalHeight(saved || TERMINAL_HEIGHT, window.innerHeight);
    } catch {
      return TERMINAL_HEIGHT;
    }
  });
  const save = useCallback((next: number) => {
    const value = clampTerminalHeight(next, window.innerHeight);
    setHeight(value);
    try {
      if (value === TERMINAL_HEIGHT) window.localStorage.removeItem(HEIGHT_KEY);
      else window.localStorage.setItem(HEIGHT_KEY, String(value));
    } catch {
      // Private windows: the height lasts until the tab closes.
    }
  }, []);
  return [height, save];
}

interface FoundFolder {
  path: string;
  short: string;
}

/** The project folders the pane offers when the plan has none linked: the ones the Projects page finds. */
function useFoundFolders(enabled: boolean): { folders: FoundFolder[]; home: string | null } {
  const [found, setFound] = useState<{ folders: FoundFolder[]; home: string | null }>({ folders: [], home: null });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetch("/api/projects")
      .then((r) => r.json())
      .then((body: { home?: string; folders?: { projects?: { path: string; short: string }[] }[] }) => {
        if (!live) return;
        const folders = (body.folders ?? []).flatMap((f) => f.projects ?? []).map((p) => ({ path: p.path, short: p.short }));
        setFound({ folders, home: body.home ?? null });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [enabled]);
  return found;
}

/** One terminal: an xterm wired to a session in main. Mounted for as long as the tab exists, hidden when another tab shows. */
function TerminalView({ bridge, session, shown, mode }: { bridge: TerminalBridge; session: TerminalSession; shown: boolean; mode: "light" | "dark" }) {
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<{ terminal: Terminal; fit: FitAddon } | null>(null);
  const modeRef = useRef(mode);
  const kindRef = useRef(session.kind);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    let disposed = false;
    const cleanups: (() => void)[] = [];
    void (async () => {
      // xterm loads only when a terminal opens, so the browser build never fetches it.
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (disposed) return;
      const terminal = new Terminal({
        fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
        fontSize: 12,
        lineHeight: 1.15,
        cursorBlink: true,
        scrollback: 5000,
        macOptionIsMeta: true,
        allowTransparency: false,
        theme: terminalTheme(modeRef.current),
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(element);
      term.current = { terminal, fit };
      // Control+` belongs to the workspace (it shuts the drawer), not to the program in the terminal.
      terminal.attachCustomKeyEventHandler((e) => !isTerminalToggle(e));
      const refit = () => {
        if (disposed || element.offsetWidth === 0 || element.offsetHeight === 0) return;
        try {
          fit.fit();
        } catch {
          // Not laid out yet.
        }
      };
      refit();
      // Output that arrives before the replay comes back is already in it (main sends what's
      // waiting before it answers), so it's dropped; everything after is written as it comes.
      let replayed = false;
      let stoppedEarly: { exitCode: number | null } | null = session.exited ? { exitCode: session.exitCode } : null;
      cleanups.push(
        bridge.onData(({ id, data }) => {
          if (id === session.id && replayed) terminal.write(data);
        }),
        bridge.onExit(({ id, exitCode }) => {
          if (id !== session.id) return;
          if (replayed) terminal.write(exitLine(kindRef.current, exitCode));
          else stoppedEarly = { exitCode };
        }),
      );
      const typed = terminal.onData((data) => bridge.write(session.id, data));
      const resized = terminal.onResize(({ cols, rows }) => bridge.resize(session.id, cols, rows));
      cleanups.push(
        () => typed.dispose(),
        () => resized.dispose(),
      );
      const observer = new ResizeObserver(() => refit());
      observer.observe(element);
      cleanups.push(() => observer.disconnect());
      const earlier = await bridge.replay(session.id);
      if (disposed) return;
      if (earlier) terminal.write(earlier);
      replayed = true;
      if (stoppedEarly) terminal.write(exitLine(kindRef.current, stoppedEarly.exitCode));
      else bridge.resize(session.id, terminal.cols, terminal.rows);
    })();
    return () => {
      disposed = true;
      cleanups.forEach((c) => c());
      term.current?.terminal.dispose();
      term.current = null;
    };
    // A view belongs to one session for its whole life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, session.id]);

  useEffect(() => {
    modeRef.current = mode;
    if (term.current) term.current.terminal.options.theme = terminalTheme(mode);
  }, [mode]);

  useEffect(() => {
    if (!shown || !term.current) return;
    const { terminal, fit } = term.current;
    try {
      fit.fit();
    } catch {
      // Not laid out yet; the ResizeObserver fits it when it is.
    }
    terminal.focus();
  }, [shown]);

  return <div ref={box} className="ws-term__view" hidden={!shown} />;
}

export function TerminalPane({ bridge, open, folder, height, onResize, onClose, onToast }: { bridge: TerminalBridge; open: boolean; folder: string | null; height: number; onResize: (height: number) => void; onClose: () => void; onToast: (text: string) => void }) {
  const { resolved } = useTheme();
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [starting, setStarting] = useState<TerminalKind | null>(null);
  const [picked, setPicked] = useState("");
  const found = useFoundFolders(open && !folder);
  const cwd = folder ?? picked;

  // Terminals outlive the page: pick up the ones already running.
  useEffect(() => {
    let live = true;
    void bridge.list().then((list) => {
      if (!live) return;
      setSessions(list);
      setActive((a) => a ?? list[list.length - 1]?.id ?? null);
    });
    const stop = bridge.onExit(({ id, exitCode }) => setSessions((all) => all.map((s) => (s.id === id ? { ...s, exited: true, exitCode } : s))));
    return () => {
      live = false;
      stop();
    };
  }, [bridge]);

  const start = useCallback(
    async (kind: TerminalKind) => {
      if (!cwd) {
        onToast("Pick a project folder for the terminal first, or link one to the plan in the Project panel.");
        return;
      }
      setStarting(kind);
      try {
        const result = await bridge.create({ kind, cwd, cols: 100, rows: 24 });
        if ("error" in result) onToast(result.error);
        else {
          setSessions((all) => [...all, result.session]);
          setActive(result.session.id);
        }
      } finally {
        setStarting(null);
      }
    },
    [bridge, cwd, onToast],
  );

  const close = (id: string) => {
    void bridge.kill(id);
    const at = sessions.findIndex((s) => s.id === id);
    const rest = sessions.filter((s) => s.id !== id);
    setSessions(rest);
    if (active === id) setActive(rest[Math.min(at, rest.length - 1)]?.id ?? null);
  };

  // Dragging the top edge sets the height; arrow keys work once it has focus, double-click resets.
  const drag = useRef<{ y: number; height: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, height };
    setDragging(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current) onResize(drag.current.height + (drag.current.y - e.clientY));
  };
  const up = () => {
    drag.current = null;
    setDragging(false);
  };
  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === "ArrowUp") onResize(height + step);
    else if (e.key === "ArrowDown") onResize(height - step);
    else return;
    e.preventDefault();
  };

  const shownId = sessions.some((s) => s.id === active) ? active : (sessions[sessions.length - 1]?.id ?? null);
  const where = cwd ? shortPath(cwd, found.home) : null;

  return (
    <section className="ws-term" aria-label="Terminal" hidden={!open}>
      <div
        className={cx("ws-term__grip", dragging && "is-dragging")}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Drag to resize the terminal. Double-click to reset."
        aria-valuenow={height}
        tabIndex={0}
        title="Drag to resize. Double-click to reset."
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={() => onResize(TERMINAL_HEIGHT)}
        onKeyDown={key}
      />
      <header className="ws-term__head">
        <div className="ws-term__tabs" role="tablist" aria-label="Terminals">
          {sessions.map((s) => (
            <div key={s.id} className={cx("ws-term__tab", s.id === shownId && "is-on", s.exited && "is-exited")} role="presentation">
              <button type="button" role="tab" aria-selected={s.id === shownId} className="ws-term__tabbtn" title={s.cwd} onClick={() => setActive(s.id)}>
                {s.kind === "claude" ? <AnswererMark id="agent:claude-code" className="ws-term__mark" /> : <Icon name="terminal" size={13} />}
                <span>{tabLabel(s)}</span>
              </button>
              <button type="button" className="ws-term__x" aria-label={`Close ${tabLabel(s)}`} title="Close (stops what runs in it)" onClick={() => close(s.id)}>
                <Icon name="close" size={11} />
              </button>
            </div>
          ))}
        </div>
        <div className="ws-term__tools">
          {folder ? (
            <span className="ws-term__where" title={folder}>
              {where}
            </span>
          ) : (
            <select className="mk-input mk-sm ws-term__pick" value={picked} onChange={(e) => setPicked(e.target.value)} aria-label="Project folder for new terminals">
              <option value="">Pick a project folder</option>
              {found.folders.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.short}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="ws-term__btn" disabled={!cwd || starting !== null} onClick={() => void start("shell")} title={cwd ? `A shell in ${where}` : "Pick a folder first"}>
            <Icon name="plus" size={13} /> New terminal
          </button>
          <button type="button" className="ws-term__btn" disabled={!cwd || starting !== null} onClick={() => void start("claude")} title={cwd ? `Claude Code in ${where}, with StackWise's plugin` : "Pick a folder first"}>
            <AnswererMark id="agent:claude-code" className="ws-term__mark" /> New Claude session
          </button>
          <button type="button" className="ws-iconbtn" aria-label="Hide the terminal" title="Hide (Control+`). Terminals keep running." onClick={onClose}>
            <Icon name="close" size={13} />
          </button>
        </div>
      </header>
      <div className="ws-term__body">
        {sessions.map((s) => (
          <TerminalView key={s.id} bridge={bridge} session={s} shown={open && s.id === shownId} mode={resolved} />
        ))}
        {sessions.length === 0 && (
          <div className="ws-term__empty">
            <p>
              Run a shell or a Claude Code session {where ? <>in <code>{where}</code></> : "in a project folder"}, beside the plan. Claude Code gets StackWise&apos;s plugin, so it checks the stack as it builds.
            </p>
            <div className="ws-term__emptybtns">
              <button type="button" className="mk-btn mk-sm" disabled={!cwd || starting !== null} onClick={() => void start("shell")}>
                <Icon name="terminal" size={14} /> New terminal
              </button>
              <button type="button" className="mk-btn mk-btn--primary mk-sm" disabled={!cwd || starting !== null} onClick={() => void start("claude")}>
                New Claude session
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
