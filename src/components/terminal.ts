/**
 * The terminal pane's page side, without React: the bridge electron/preload.cjs hands the Mac
 * app's page (absent in a browser, where the pane doesn't exist), and the pure parts the pane
 * reads: tab names, exit lines, its height, and the xterm colors for light and dark.
 */

export type TerminalKind = "shell" | "claude";

export interface TerminalSession {
  id: string;
  kind: TerminalKind;
  /** The real path it started in. */
  cwd: string;
  exited: boolean;
  exitCode: number | null;
}

/** window.stackwiseTerminal, from electron/preload.cjs. The page picks a kind and a folder; main decides the rest. */
export interface TerminalBridge {
  create(request: { kind: TerminalKind; cwd: string; cols: number; rows: number }): Promise<{ session: TerminalSession } | { error: string }>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  kill(id: string): Promise<boolean>;
  list(): Promise<TerminalSession[]>;
  replay(id: string): Promise<string | null>;
  onData(cb: (payload: { id: string; data: string }) => void): () => void;
  onExit(cb: (payload: { id: string; exitCode: number | null }) => void): () => void;
}

declare global {
  interface Window {
    stackwiseTerminal?: TerminalBridge;
  }
}

/** The bridge, only inside the Mac app on StackWise's own page. */
export function terminalBridge(): TerminalBridge | null {
  if (typeof window === "undefined") return null;
  return window.stackwiseTerminal ?? null;
}

const folderName = (cwd: string) => cwd.replace(/\/+$/, "").split("/").pop() || cwd;

/** A tab's name: what runs and where ("Claude: my-app"). */
export function tabLabel(session: Pick<TerminalSession, "kind" | "cwd">): string {
  return `${session.kind === "claude" ? "Claude" : "Terminal"}: ${folderName(session.cwd)}`;
}

/** The line written into a terminal when what ran in it stops. */
export function exitLine(kind: TerminalKind, exitCode: number | null): string {
  const code = exitCode === null ? "" : ` (exit code ${exitCode})`;
  const hint = kind === "claude" && exitCode === 127 ? " Claude Code isn't installed, or isn't on your shell's PATH." : "";
  return `\r\n\x1b[2m[${kind === "claude" ? "Claude Code" : "The shell"} stopped${code}.${hint} Close the tab, or open a new one.]\x1b[0m\r\n`;
}

/** A path with the home folder as ~, for the folder picker. */
export function shortPath(path: string, home: string | null): string {
  if (home) return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  return path.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

export const TERMINAL_HEIGHT = 300;
const MIN_HEIGHT = 140;

/** The pane's height: at least MIN_HEIGHT, and it leaves the bar and some canvas above it. */
export function clampTerminalHeight(height: number, windowHeight: number): number {
  const max = Math.max(MIN_HEIGHT, Math.round(windowHeight * 0.75) - 52);
  return Math.round(Math.min(max, Math.max(MIN_HEIGHT, Number.isFinite(height) ? height : TERMINAL_HEIGHT)));
}

/** Whether a key press is the pane's toggle: Control+` (the backquote key, whatever the layout prints). */
export function isTerminalToggle(e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "code" | "key">): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && (e.code === "Backquote" || e.key === "`");
}

/** xterm's colors, close to Terminal.app's on the app's own light and dark backgrounds. */
export function terminalTheme(mode: "light" | "dark") {
  return mode === "dark"
    ? {
        background: "#1c1c1e",
        foreground: "#f5f5f7",
        cursor: "#f5f5f7",
        cursorAccent: "#1c1c1e",
        selectionBackground: "rgba(10, 132, 255, 0.35)",
        black: "#1c1c1e",
        red: "#ff6961",
        green: "#5dd879",
        yellow: "#ffd60a",
        blue: "#4aa3ff",
        magenta: "#da8fff",
        cyan: "#70d7ff",
        white: "#d1d1d6",
        brightBlack: "#8e8e93",
        brightRed: "#ff8c85",
        brightGreen: "#7ee797",
        brightYellow: "#ffe45c",
        brightBlue: "#7cbcff",
        brightMagenta: "#e5b0ff",
        brightCyan: "#9ce4ff",
        brightWhite: "#ffffff",
      }
    : {
        background: "#ffffff",
        foreground: "#1d1d1f",
        cursor: "#1d1d1f",
        cursorAccent: "#ffffff",
        selectionBackground: "rgba(0, 113, 227, 0.22)",
        black: "#1d1d1f",
        red: "#c41a16",
        green: "#007400",
        yellow: "#826b00",
        blue: "#0b4fd1",
        magenta: "#a626a4",
        cyan: "#0e7c86",
        white: "#c7c7cc",
        brightBlack: "#6e6e73",
        brightRed: "#e0362f",
        brightGreen: "#248a3d",
        brightYellow: "#a1850b",
        brightBlue: "#0071e3",
        brightMagenta: "#bf5af2",
        brightCyan: "#0a8ea0",
        brightWhite: "#3a3a3c",
      };
}
