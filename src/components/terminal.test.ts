import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clampTerminalHeight, exitLine, isTerminalToggle, shortPath, tabLabel, terminalTheme } from "./terminal";

// The main process's rules are CommonJS (electron/ is run by Electron, not built), so they're
// loaded the way Electron loads them.
const core = createRequire(import.meta.url)(path.join(process.cwd(), "electron", "terminal-core.cjs")) as {
  MAX_SESSIONS: number;
  resolveShell(envShell: unknown, etcShells: string): string;
  sessionCommand(kind: string, options: { shell: string; pluginDir?: string | null; pluginInstalled?: boolean }): { file: string; args: string[] };
  stackwisePluginInstalled(output: string): boolean;
  ptyEnv(env: Record<string, string | undefined>, shell: string): Record<string, string>;
  resolveCwd(input: unknown, options: { home: string; known: Set<string>; fsx: { realpath(p: string): string; isDirectory(p: string): boolean } }): { path: string } | { error: string };
  knownFolders(options: { stackwiseHome: string; home: string; fsx: { readJson(file: string): unknown; listDirs(dir: string, files?: boolean): string[]; realpath(p: string): string } }): Set<string>;
  trimScrollback(text: string, limit: number): string;
  createRegistry(options: Record<string, unknown>): Registry;
};

interface Registry {
  create(request: { kind: string; cwd: string; cols?: number; rows?: number }): { id: string; kind: string; cwd: string; exited: boolean; exitCode: number | null };
  write(id: string, data: unknown): boolean;
  resize(id: string, cols: number, rows: number): boolean;
  replay(id: string): string | null;
  kill(id: string): boolean;
  list(): { id: string; kind: string; exited: boolean; exitCode: number | null }[];
  killAll(): void;
}

const SHELLS = "# List of acceptable shells\n/bin/bash\n/bin/zsh\n/bin/sh\n/opt/homebrew/bin/fish\n";

describe("the shell a terminal runs", () => {
  it("is $SHELL when the system lists it, zsh otherwise", () => {
    expect(core.resolveShell("/bin/bash", SHELLS)).toBe("/bin/bash");
    expect(core.resolveShell("/opt/homebrew/bin/fish", SHELLS)).toBe("/opt/homebrew/bin/fish");
    expect(core.resolveShell("/tmp/evil", SHELLS)).toBe("/bin/zsh");
    expect(core.resolveShell("bash", SHELLS)).toBe("/bin/zsh");
    expect(core.resolveShell(undefined, SHELLS)).toBe("/bin/zsh");
    expect(core.resolveShell("/bin/bash", "")).toBe("/bin/zsh");
  });
});

describe("what a session starts", () => {
  it("a shell is the login shell, nothing else", () => {
    expect(core.sessionCommand("shell", { shell: "/bin/bash", pluginDir: "/x/plugin" })).toEqual({ file: "/bin/bash", args: ["-l"] });
  });

  it("Claude Code runs through a login shell with the plugin folder as an argument, never in the script", () => {
    const { file, args } = core.sessionCommand("claude", { shell: "/bin/zsh", pluginDir: "/Users/me/My Apps/StackWise.app/Contents/Resources/plugin" });
    expect(file).toBe("/bin/zsh");
    expect(args).toEqual(["-l", "-i", "-c", 'exec claude "$@"', "claude", "--plugin-dir", "/Users/me/My Apps/StackWise.app/Contents/Resources/plugin"]);
  });

  it("leaves --plugin-dir out when the plugin is installed or there's no folder", () => {
    expect(core.sessionCommand("claude", { shell: "/bin/zsh", pluginDir: "/p", pluginInstalled: true }).args).toEqual(["-l", "-i", "-c", 'exec claude "$@"', "claude"]);
    expect(core.sessionCommand("claude", { shell: "/bin/zsh", pluginDir: null }).args).toEqual(["-l", "-i", "-c", 'exec claude "$@"', "claude"]);
  });

  it("uses zsh for Claude Code when the person's shell doesn't speak POSIX", () => {
    expect(core.sessionCommand("claude", { shell: "/opt/homebrew/bin/fish" }).file).toBe("/bin/zsh");
    expect(core.sessionCommand("shell", { shell: "/opt/homebrew/bin/fish" }).file).toBe("/opt/homebrew/bin/fish");
  });

  it("refuses anything but the two kinds", () => {
    expect(() => core.sessionCommand("rm -rf ~", { shell: "/bin/zsh" })).toThrow();
  });
});

describe("whether the StackWise plugin is installed", () => {
  it("reads claude plugin list --json, with noise from the shell around it", () => {
    const list = JSON.stringify([
      { id: "figma@claude-plugins-official", enabled: true },
      { id: "stackwise@stackwise", enabled: true },
    ]);
    expect(core.stackwisePluginInstalled(list)).toBe(true);
    expect(core.stackwisePluginInstalled(`Welcome back!\n${list}\n`)).toBe(true);
    expect(core.stackwisePluginInstalled(JSON.stringify([{ id: "stackwise@stackwise", enabled: false }]))).toBe(false);
    expect(core.stackwisePluginInstalled(JSON.stringify([{ id: "stackwise-extras@x", enabled: true }]))).toBe(false);
    expect(core.stackwisePluginInstalled("command not found: claude")).toBe(false);
    expect(core.stackwisePluginInstalled("[not json]")).toBe(false);
  });
});

describe("the terminal's environment", () => {
  it("carries who you are and the PATH, and nothing of StackWise's", () => {
    const env = core.ptyEnv(
      {
        HOME: "/Users/me",
        USER: "me",
        PATH: "/usr/bin:/bin",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        OPENAI_API_KEY: "sk-secret",
        STACKWISE_HOME: "/Users/me/.stackwise",
        STACKWISE_DESKTOP: "1",
        npm_config_user_agent: "pnpm",
        ELECTRON_RUN_AS_NODE: "1",
        NODE_OPTIONS: "--inspect",
      },
      "/bin/zsh",
    );
    expect(env).toEqual({ HOME: "/Users/me", USER: "me", PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", SHELL: "/bin/zsh", TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "StackWise" });
  });
});

describe("the folder a terminal opens in", () => {
  const dirs = new Set(["/Users/me", "/Users/me/Projects", "/Users/me/Projects/app", "/Users/me/Projects/other", "/tmp", "/Users/me/link-out"]);
  const links: Record<string, string> = { "/Users/me/link-out": "/tmp", "/Users/me/Projects/alias": "/Users/me/Projects/app" };
  const fsx = {
    realpath(p: string) {
      const real = links[p] ?? p;
      if (!dirs.has(real) && !real.endsWith(".txt")) throw new Error("ENOENT");
      return real;
    },
    isDirectory: (p: string) => dirs.has(p),
  };
  const known = new Set(["/Users/me/Projects/app"]);
  const resolve = (input: unknown) => core.resolveCwd(input, { home: "/Users/me", known, fsx });

  it("takes a known project folder, as typed, with ~, or through a link", () => {
    expect(resolve("/Users/me/Projects/app")).toEqual({ path: "/Users/me/Projects/app" });
    expect(resolve("~/Projects/app")).toEqual({ path: "/Users/me/Projects/app" });
    expect(resolve("/Users/me/Projects/alias")).toEqual({ path: "/Users/me/Projects/app" });
  });

  it("refuses everything else", () => {
    expect(resolve("/Users/me/Projects/other")).toHaveProperty("error", expect.stringContaining("doesn't know"));
    expect(resolve("/Users/me/Projects/missing")).toHaveProperty("error", "That folder doesn't exist.");
    expect(resolve("/Users/me/notes.txt")).toHaveProperty("error", "That isn't a folder.");
    expect(resolve("/tmp")).toHaveProperty("error", expect.stringContaining("home folder"));
    expect(resolve("/Users/me/link-out")).toHaveProperty("error", expect.stringContaining("home folder"));
    expect(resolve("/Users/me")).toHaveProperty("error", expect.stringContaining("home folder"));
    expect(resolve("Projects/app")).toHaveProperty("error", "That isn't a full path.");
    expect(resolve("")).toHaveProperty("error");
    expect(resolve(42)).toHaveProperty("error");
  });

  it("knows plans' linked folders and the projects under the profile's folders", () => {
    const files: Record<string, unknown> = {
      "/Users/me/.stackwise/profile.json": { folders: ["~/Projects", "~/Gone"] },
      "/Users/me/.stackwise/plans/a1.json": { id: "a1", local: { folder: "~/Work/client" } },
      "/Users/me/.stackwise/plans/b2.json": { id: "b2", local: {} },
      "/Users/me/.stackwise/plans/c3.json": { id: "c3", local: { folder: "/Users/me/Deleted" } },
    };
    const listing: Record<string, string[]> = {
      "/Users/me/Projects": ["app", ".hidden", "other"],
      "/Users/me/.stackwise/plans": ["a1.json", "b2.json", "c3.json", "notes.md"],
    };
    const real = new Set(["/Users/me/Projects/app", "/Users/me/Projects/other", "/Users/me/Work/client"]);
    const result = core.knownFolders({
      stackwiseHome: "/Users/me/.stackwise",
      home: "/Users/me",
      fsx: {
        readJson: (file) => files[file] ?? null,
        listDirs: (dir) => listing[dir] ?? [],
        realpath: (p) => {
          if (!real.has(p)) throw new Error("ENOENT");
          return p;
        },
      },
    });
    expect([...result].sort()).toEqual(["/Users/me/Projects/app", "/Users/me/Projects/other", "/Users/me/Work/client"]);
  });

  it("looks in ~/Projects when there's no profile yet", () => {
    const result = core.knownFolders({
      stackwiseHome: "/Users/me/.stackwise",
      home: "/Users/me",
      fsx: { readJson: () => null, listDirs: (dir) => (dir === "/Users/me/Projects" ? ["app"] : []), realpath: (p) => p },
    });
    expect([...result]).toEqual(["/Users/me/Projects/app"]);
  });
});

/** A pty that records what it's asked and lets the test print and exit. */
function fakePty() {
  const spawned: { file: string; args: string[]; cwd: string; env: Record<string, string>; cols: number; rows: number; pty: FakePty }[] = [];
  const spawnPty = (options: { file: string; args: string[]; cwd: string; env: Record<string, string>; cols: number; rows: number }) => {
    const pty = new FakePty();
    spawned.push({ ...options, pty });
    return pty;
  };
  return { spawned, spawnPty };
}
class FakePty {
  written: string[] = [];
  sizes: [number, number][] = [];
  killed = 0;
  private dataCb: (data: string) => void = () => undefined;
  private exitCb: (e: { exitCode: number }) => void = () => undefined;
  onData(cb: (data: string) => void) {
    this.dataCb = cb;
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitCb = cb;
  }
  write(data: string) {
    this.written.push(data);
  }
  resize(cols: number, rows: number) {
    this.sizes.push([cols, rows]);
  }
  kill() {
    this.killed += 1;
  }
  print(data: string) {
    this.dataCb(data);
  }
  exit(exitCode: number) {
    this.exitCb({ exitCode });
  }
}

function registry(options: Record<string, unknown> = {}) {
  const { spawned, spawnPty } = fakePty();
  const sent: [string, unknown][] = [];
  const timers: { fn: () => void; cleared: boolean }[] = [];
  const reg = core.createRegistry({
    spawnPty,
    send: (channel: string, payload: unknown) => sent.push([channel, payload]),
    command: (kind: string) => core.sessionCommand(kind, { shell: "/bin/zsh", pluginDir: "/p" }),
    env: { HOME: "/Users/me" },
    flushMs: 0,
    timers: {
      set: (fn: () => void) => {
        const timer = { fn, cleared: false };
        timers.push(timer);
        return timer;
      },
      clear: (timer: { cleared: boolean }) => {
        timer.cleared = true;
      },
    },
    ...options,
  });
  const runTimers = () => timers.filter((t) => !t.cleared).forEach((t) => ((t.cleared = true), t.fn()));
  return { reg, spawned, sent, runTimers };
}

describe("the session registry", () => {
  it("starts sessions with the command, folder, environment and a sane size", () => {
    const { reg, spawned } = registry();
    const shell = reg.create({ kind: "shell", cwd: "/Users/me/Projects/app", cols: 120, rows: 30 });
    const claude = reg.create({ kind: "claude", cwd: "/Users/me/Projects/app", cols: -4, rows: 1e9 });
    expect(shell).toEqual({ id: "t1", kind: "shell", cwd: "/Users/me/Projects/app", exited: false, exitCode: null });
    expect(claude.id).toBe("t2");
    expect(spawned[0]).toMatchObject({ file: "/bin/zsh", args: ["-l"], cwd: "/Users/me/Projects/app", env: { HOME: "/Users/me" }, cols: 120, rows: 30 });
    expect(spawned[1]).toMatchObject({ args: ["-l", "-i", "-c", 'exec claude "$@"', "claude", "--plugin-dir", "/p"], cols: 80, rows: 24 });
    expect(reg.list().map((s) => s.id)).toEqual(["t1", "t2"]);
  });

  it("refuses unknown kinds and more than the limit", () => {
    const { reg } = registry({ maxSessions: 2 });
    expect(() => reg.create({ kind: "bash -c x", cwd: "/x" })).toThrow();
    reg.create({ kind: "shell", cwd: "/x" });
    reg.create({ kind: "shell", cwd: "/x" });
    expect(() => reg.create({ kind: "shell", cwd: "/x" })).toThrow(/at most 2/);
  });

  it("passes typing and sizes to the right pty, and ignores bad ones", () => {
    const { reg, spawned } = registry();
    const { id } = reg.create({ kind: "shell", cwd: "/x" });
    expect(reg.write(id, "ls\r")).toBe(true);
    expect(reg.write(id, 42)).toBe(false);
    expect(reg.write(id, "x".repeat(2 * 1024 * 1024))).toBe(false);
    expect(reg.write("t99", "ls")).toBe(false);
    expect(reg.resize(id, 100, 40)).toBe(true);
    expect(reg.resize(id, 0, 40)).toBe(false);
    expect(reg.resize(id, 1.5, 40)).toBe(false);
    expect(spawned[0].pty.written).toEqual(["ls\r"]);
    expect(spawned[0].pty.sizes).toEqual([[100, 40]]);
  });

  it("streams output to the window and keeps it for a replay", () => {
    const { reg, spawned, sent } = registry();
    const { id } = reg.create({ kind: "shell", cwd: "/x" });
    spawned[0].pty.print("hello ");
    spawned[0].pty.print("world\r\n");
    expect(sent).toEqual([
      ["terminal:data", { id, data: "hello " }],
      ["terminal:data", { id, data: "world\r\n" }],
    ]);
    expect(reg.replay(id)).toBe("hello world\r\n");
    expect(reg.replay("t99")).toBeNull();
  });

  it("batches output, and sends what's waiting before a replay answers", () => {
    const { reg, spawned, sent, runTimers } = registry({ flushMs: 8 });
    const { id } = reg.create({ kind: "shell", cwd: "/x" });
    spawned[0].pty.print("a");
    spawned[0].pty.print("b");
    expect(sent).toEqual([]);
    runTimers();
    expect(sent).toEqual([["terminal:data", { id, data: "ab" }]]);
    spawned[0].pty.print("c");
    expect(reg.replay(id)).toBe("abc");
    expect(sent.at(-1)).toEqual(["terminal:data", { id, data: "c" }]);
    runTimers();
    expect(sent).toHaveLength(2);
  });

  it("keeps only the end of a long scrollback, from a line break", () => {
    expect(core.trimScrollback("one\ntwo\nthree\n", 100)).toBe("one\ntwo\nthree\n");
    expect(core.trimScrollback("one\ntwo\nthree\n", 9)).toBe("three\n");
    const { reg, spawned } = registry({ scrollback: 10 });
    const { id } = reg.create({ kind: "shell", cwd: "/x" });
    spawned[0].pty.print("line one\nline two\n");
    expect(reg.replay(id)).toBe("line two\n");
  });

  it("marks a session that stops, and tells the window", () => {
    const { reg, spawned, sent } = registry();
    const { id } = reg.create({ kind: "claude", cwd: "/x" });
    spawned[0].pty.exit(127);
    expect(sent.at(-1)).toEqual(["terminal:exit", { id, exitCode: 127 }]);
    expect(reg.list()[0]).toMatchObject({ id, exited: true, exitCode: 127 });
    expect(reg.write(id, "x")).toBe(false);
  });

  it("kills one session, or all of them on quit", () => {
    const { reg, spawned } = registry();
    const a = reg.create({ kind: "shell", cwd: "/x" });
    reg.create({ kind: "claude", cwd: "/x" });
    const c = reg.create({ kind: "shell", cwd: "/x" });
    spawned[2].pty.exit(0);
    expect(reg.kill(a.id)).toBe(true);
    expect(reg.kill(a.id)).toBe(false);
    expect(spawned[0].pty.killed).toBe(1);
    reg.killAll();
    expect(reg.list()).toEqual([]);
    expect(spawned[1].pty.killed).toBe(1);
    // One that already stopped isn't killed again.
    expect(spawned[2].pty.killed).toBe(0);
    expect(reg.replay(c.id)).toBeNull();
  });
});

describe("the pane", () => {
  it("names tabs by what runs and where", () => {
    expect(tabLabel({ kind: "claude", cwd: "/Users/me/Projects/app" })).toBe("Claude: app");
    expect(tabLabel({ kind: "shell", cwd: "/Users/me/Projects/app/" })).toBe("Terminal: app");
  });

  it("says when a session stops, with a hint when claude isn't there", () => {
    expect(exitLine("shell", 0)).toContain("The shell stopped (exit code 0).");
    expect(exitLine("claude", 127)).toContain("isn't installed");
    expect(exitLine("claude", 1)).not.toContain("isn't installed");
  });

  it("shortens paths in the home folder", () => {
    expect(shortPath("/Users/me/Projects/app", "/Users/me")).toBe("~/Projects/app");
    expect(shortPath("/Users/mean/x", "/Users/me")).toBe("/Users/mean/x");
    expect(shortPath("/Users/me/Projects/app", null)).toBe("~/Projects/app");
  });

  it("keeps its height between a minimum and most of the window", () => {
    expect(clampTerminalHeight(50, 900)).toBe(140);
    expect(clampTerminalHeight(300, 900)).toBe(300);
    expect(clampTerminalHeight(5000, 900)).toBe(623);
    expect(clampTerminalHeight(Number.NaN, 900)).toBe(300);
  });

  it("toggles on Control+backquote only", () => {
    const key = (over: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, altKey: false, code: "", key: "", ...over });
    expect(isTerminalToggle(key({ ctrlKey: true, code: "Backquote", key: "`" }))).toBe(true);
    expect(isTerminalToggle(key({ ctrlKey: true, code: "Backquote", key: "<" }))).toBe(true);
    expect(isTerminalToggle(key({ metaKey: true, code: "Backquote", key: "`" }))).toBe(false);
    expect(isTerminalToggle(key({ ctrlKey: true, metaKey: true, code: "Backquote" }))).toBe(false);
    expect(isTerminalToggle(key({ ctrlKey: true, code: "KeyK", key: "k" }))).toBe(false);
  });

  it("has light and dark colors", () => {
    expect(terminalTheme("light").background).toBe("#ffffff");
    expect(terminalTheme("dark").background).toBe("#1c1c1e");
  });
});
