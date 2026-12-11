// The terminal pane's rules, with nothing of Electron or node-pty in them, so Vitest can check
// them (src/components/terminal.test.ts). terminal.cjs hands in the file system, the pty and the
// window; this file decides what may run, where, and with which environment.
const path = require("node:path");

/** The only things the page may ask to start. Never a command line. */
const KINDS = ["shell", "claude"];
/** At most this many terminals at once, so a stuck page can't fork the machine to death. */
const MAX_SESSIONS = 12;
/** Output kept per terminal, so a terminal reopened after a page change shows where it was. */
const SCROLLBACK_BYTES = 256 * 1024;
/** One write from the page is a keystroke or a paste, never more than this. */
const MAX_WRITE = 1024 * 1024;

/** Shells that take `-c 'exec claude "$@"' claude <args>` the POSIX way. */
const POSIX_SHELLS = new Set(["zsh", "bash", "sh", "ksh", "dash"]);

/**
 * The person's shell: $SHELL when it's an absolute path listed in /etc/shells, else zsh, which
 * every Mac has. A shell that isn't in /etc/shells isn't one the system vouches for.
 */
function resolveShell(envShell, etcShells) {
  const listed = new Set(
    String(etcShells || "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#")),
  );
  if (typeof envShell === "string" && path.isAbsolute(envShell) && listed.has(envShell)) return envShell;
  return "/bin/zsh";
}

/**
 * What a terminal runs. A shell is the person's own login shell. A Claude Code session is
 * `claude` started through a login, interactive shell (so it finds claude on the PATH the person's
 * own setup builds, even when the app was opened from Finder with launchd's bare PATH), with the
 * StackWise plugin passed by folder unless it's already installed. The arguments travel as "$@",
 * never pasted into the script, so nothing in them is read by the shell.
 */
function sessionCommand(kind, { shell, pluginDir = null, pluginInstalled = false }) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown terminal kind: ${kind}`);
  if (kind === "shell") return { file: shell, args: ["-l"] };
  const posix = POSIX_SHELLS.has(path.basename(shell)) ? shell : "/bin/zsh";
  const claudeArgs = pluginDir && !pluginInstalled ? ["--plugin-dir", pluginDir] : [];
  return { file: posix, args: ["-l", "-i", "-c", 'exec claude "$@"', "claude", ...claudeArgs] };
}

/** Whether `claude plugin list --json` shows StackWise's plugin installed and on. Anything unreadable counts as no. */
function stackwisePluginInstalled(output) {
  const text = String(output || "");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end < start) return false;
  try {
    const list = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(list) && list.some((p) => p && typeof p.id === "string" && p.id.split("@")[0] === "stackwise" && p.enabled !== false);
  } catch {
    return false;
  }
}

/** Variables the terminal gets from the app's own environment; everything else is left behind. */
const PASS_THROUGH = ["HOME", "USER", "LOGNAME", "PATH", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "__CF_USER_TEXT_ENCODING"];

/**
 * The terminal's environment: who you are and where things are, and nothing of StackWise's.
 * The app's own process carries the dev server's variables in development (npm_*, Electron's,
 * STACKWISE_*) and none of that, nor any key, belongs in a terminal. The login shell builds the
 * rest from the person's own files.
 */
function ptyEnv(env, shell) {
  const out = {};
  for (const name of PASS_THROUGH) if (typeof env[name] === "string" && env[name]) out[name] = env[name];
  if (!out.LANG) out.LANG = "en_US.UTF-8";
  out.SHELL = shell;
  out.TERM = "xterm-256color";
  out.COLORTERM = "truecolor";
  out.TERM_PROGRAM = "StackWise";
  return out;
}

const expandHome = (input, home) => (input === "~" ? home : input.startsWith("~/") ? path.join(home, input.slice(2)) : input);

/** True when `child` is strictly inside `parent`. */
function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * The folder a terminal starts in, or why it can't. It has to be an existing folder inside the
 * home folder (after following links, so a link can't lead out) and one StackWise knows: linked
 * to a plan, or a project one level under a folder in the profile. `fsx` is { realpath, isDirectory }.
 */
function resolveCwd(input, { home, known, fsx }) {
  if (typeof input !== "string" || !input.trim() || input.length > 1024) return { error: "Pick a project folder first." };
  const expanded = expandHome(input.trim(), home);
  if (!path.isAbsolute(expanded)) return { error: "That isn't a full path." };
  let real;
  let realHome;
  try {
    real = fsx.realpath(expanded);
    realHome = fsx.realpath(home);
  } catch {
    return { error: "That folder doesn't exist." };
  }
  if (!fsx.isDirectory(real)) return { error: "That isn't a folder." };
  if (!inside(realHome, real)) return { error: "Terminals open only in project folders inside your home folder." };
  if (!known.has(real)) return { error: "StackWise doesn't know that folder. Link it to the plan in the Project panel first." };
  return { path: real };
}

/**
 * The project folders StackWise knows, as real paths: every plan's linked folder and every folder
 * one level under the profile's project folders (hidden ones left out). `fsx` is
 * { readJson, listDirs, realpath }; anything unreadable is skipped.
 */
function knownFolders({ stackwiseHome, home, fsx }) {
  const known = new Set();
  const add = (folder) => {
    try {
      known.add(fsx.realpath(expandHome(folder, home)));
    } catch {
      // Gone or unreadable: not a place a terminal can open.
    }
  };
  const profile = fsx.readJson(path.join(stackwiseHome, "profile.json"));
  const roots = Array.isArray(profile?.folders) ? profile.folders.filter((f) => typeof f === "string") : ["~/Projects"];
  for (const root of roots) {
    const dir = expandHome(root, home);
    if (!path.isAbsolute(dir)) continue;
    for (const name of fsx.listDirs(dir)) if (!name.startsWith(".")) add(path.join(dir, name));
  }
  for (const name of fsx.listDirs(path.join(stackwiseHome, "plans"), true)) {
    if (!name.endsWith(".json")) continue;
    const record = fsx.readJson(path.join(stackwiseHome, "plans", name));
    const folder = record?.local?.folder;
    if (typeof folder === "string" && folder) add(folder);
  }
  return known;
}

/** The last `limit` characters, cut at a line break so the replay doesn't start inside an escape sequence. */
function trimScrollback(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(-limit);
  const line = cut.indexOf("\n");
  return line >= 0 ? cut.slice(line + 1) : cut;
}

const clampSize = (value, fallback) => (Number.isInteger(value) && value >= 2 && value <= 1000 ? value : fallback);

/**
 * Every terminal the app has open. `spawnPty({ file, args, cwd, env, cols, rows })` returns a pty
 * ({ onData, onExit, write, resize, kill }); `send(channel, payload)` reaches the window. Output is
 * batched every `flushMs` (0 sends each chunk at once) and the last SCROLLBACK_BYTES are kept, so
 * the pane can come back to a terminal after the page changes.
 */
function createRegistry({ spawnPty, send, command, env, maxSessions = MAX_SESSIONS, scrollback = SCROLLBACK_BYTES, flushMs = 8, timers = { set: setTimeout, clear: clearTimeout } }) {
  const sessions = new Map();
  let next = 1;

  const flush = (session) => {
    session.timer = null;
    if (!session.pending) return;
    const data = session.pending;
    session.pending = "";
    send("terminal:data", { id: session.id, data });
  };

  const kill = (id) => {
    const session = sessions.get(id);
    if (!session) return false;
    sessions.delete(id);
    if (session.timer) timers.clear(session.timer);
    if (!session.exited) {
      try {
        session.pty.kill();
      } catch {
        // Already gone.
      }
    }
    return true;
  };

  const info = (s) => ({ id: s.id, kind: s.kind, cwd: s.cwd, exited: s.exited, exitCode: s.exitCode });

  return {
    create({ kind, cwd, cols, rows }) {
      if (!KINDS.includes(kind)) throw new Error("A terminal is a shell or a Claude Code session.");
      if (sessions.size >= maxSessions) throw new Error(`StackWise keeps at most ${maxSessions} terminals open. Close one first.`);
      const { file, args } = command(kind);
      const id = `t${next++}`;
      const pty = spawnPty({ file, args, cwd, env, cols: clampSize(cols, 80), rows: clampSize(rows, 24) });
      const session = { id, kind, cwd, pty, buffer: "", pending: "", timer: null, exited: false, exitCode: null };
      sessions.set(id, session);
      pty.onData((data) => {
        session.buffer = trimScrollback(session.buffer + data, scrollback);
        if (flushMs <= 0) return send("terminal:data", { id, data });
        session.pending += data;
        if (!session.timer) session.timer = timers.set(() => flush(session), flushMs);
      });
      pty.onExit(({ exitCode }) => {
        if (session.timer) timers.clear(session.timer);
        flush(session);
        session.exited = true;
        session.exitCode = typeof exitCode === "number" ? exitCode : null;
        if (sessions.has(id)) send("terminal:exit", { id, exitCode: session.exitCode });
      });
      return info(session);
    },
    write(id, data) {
      const session = sessions.get(id);
      if (!session || session.exited || typeof data !== "string" || data.length > MAX_WRITE) return false;
      session.pty.write(data);
      return true;
    },
    resize(id, cols, rows) {
      const session = sessions.get(id);
      if (!session || session.exited) return false;
      const c = clampSize(cols, 0);
      const r = clampSize(rows, 0);
      if (!c || !r) return false;
      session.pty.resize(c, r);
      return true;
    },
    /** What the terminal has printed lately, for a pane that's showing it again. */
    replay(id) {
      const session = sessions.get(id);
      if (!session) return null;
      // Output still waiting goes out first, so the page can drop every chunk that arrives before
      // this answer (it's in the replay) and write every one after it.
      if (session.timer) timers.clear(session.timer);
      flush(session);
      return session.buffer;
    },
    kill,
    list() {
      return [...sessions.values()].map(info);
    },
    killAll() {
      for (const id of [...sessions.keys()]) kill(id);
    },
  };
}

module.exports = { KINDS, MAX_SESSIONS, SCROLLBACK_BYTES, MAX_WRITE, trimScrollback, resolveShell, sessionCommand, stackwisePluginInstalled, ptyEnv, resolveCwd, knownFolders, createRegistry };
