// The terminal pane's main-process side: real terminals (a login shell, or a Claude Code session)
// in node-pty, driven over IPC by the page through preload.cjs's narrow bridge. The rules (what
// may run, where, with which environment) are in terminal-core.cjs; this file is the wiring.
const { ipcMain } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const core = require("./terminal-core.cjs");

/**
 * node-pty, loaded on the first terminal so a broken native module can't stop the app starting.
 * Packaged, after-pack.cjs puts it in Contents/Resources/node-pty (outside app.asar: its
 * spawn-helper has to be a real executable file). The published package ships spawn-helper
 * without its execute bit, and posix_spawnp then fails, so it's set here if it's missing.
 */
function loadPty(app) {
  const dir = app.isPackaged ? path.join(process.resourcesPath, "node-pty") : path.dirname(require.resolve("node-pty/package.json"));
  const helper = path.join(dir, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
  try {
    const { mode } = fs.statSync(helper);
    if (!(mode & 0o111)) fs.chmodSync(helper, mode | 0o755);
  } catch {
    // A build from source keeps its helper in build/Release, already executable.
  }
  return require(dir);
}

/** The StackWise plugin folder for `claude --plugin-dir`: the repo's in development, the bundled copy in the app. */
function pluginFolder(app) {
  const dir = app.isPackaged ? path.join(process.resourcesPath, "plugin") : path.join(__dirname, "..", "plugin");
  return fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json")) ? dir : null;
}

const realFs = {
  realpath: (p) => fs.realpathSync(p),
  isDirectory: (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  readJson: (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  },
  /** Folder names in `dir` (or file names, with `files`). */
  listDirs: (dir, files = false) => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => (files ? e.isFile() : e.isDirectory()))
        .map((e) => e.name);
    } catch {
      return [];
    }
  },
};

/**
 * Wires the terminals to the window. Only the app's own page (`origin`, in the window's main
 * frame) may use them; anything else asking gets nothing. Returns `killAll` for quit.
 */
function setupTerminals({ app, getWindow, origin, stackwiseHome }) {
  const home = os.homedir();
  let etcShells = "";
  try {
    etcShells = fs.readFileSync("/etc/shells", "utf8");
  } catch {
    // No list: zsh it is.
  }
  const shell = core.resolveShell(process.env.SHELL, etcShells);
  const env = core.ptyEnv(process.env, shell);
  const pluginDir = pluginFolder(app);

  // Whether Claude Code already has StackWise's plugin, asked once, through the same login shell
  // a session uses (so claude is on the PATH). Unknown or slow counts as no: --plugin-dir is passed.
  let pluginCheck = null;
  const pluginInstalled = () => {
    if (!pluginDir) return Promise.resolve(false);
    pluginCheck ??= new Promise((resolve) => {
      execFile(core.sessionCommand("claude", { shell }).file, ["-l", "-i", "-c", "claude plugin list --json"], { env, cwd: home, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => resolve(!error && core.stackwisePluginInstalled(stdout)));
    });
    return pluginCheck;
  };

  let pty = null;
  let installed = false;
  const send = (channel, payload) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const registry = core.createRegistry({
    spawnPty: ({ file, args, cwd, env: ptyEnvironment, cols, rows }) => pty.spawn(file, args, { name: "xterm-256color", cwd, env: ptyEnvironment, cols, rows }),
    send,
    env,
    command: (kind) => core.sessionCommand(kind, { shell, pluginDir, pluginInstalled: installed }),
  });

  const trusted = (event) => {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) return false;
    try {
      return new URL(frame.url).origin === origin;
    } catch {
      return false;
    }
  };

  ipcMain.handle("terminal:create", async (event, request) => {
    if (!trusted(event)) return { error: "Not allowed." };
    const { kind, cwd, cols, rows } = request && typeof request === "object" ? request : {};
    if (!core.KINDS.includes(kind)) return { error: "A terminal is a shell or a Claude Code session." };
    const known = core.knownFolders({ stackwiseHome, home, fsx: realFs });
    const folder = core.resolveCwd(cwd, { home, known, fsx: realFs });
    if ("error" in folder) return folder;
    try {
      pty ??= loadPty(app);
      if (kind === "claude") installed = await pluginInstalled();
      return { session: registry.create({ kind, cwd: folder.path, cols, rows }) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "The terminal didn't start." };
    }
  });
  ipcMain.on("terminal:write", (event, id, data) => {
    if (trusted(event)) registry.write(id, data);
  });
  ipcMain.on("terminal:resize", (event, id, cols, rows) => {
    if (trusted(event)) registry.resize(id, cols, rows);
  });
  ipcMain.handle("terminal:kill", (event, id) => trusted(event) && registry.kill(id));
  ipcMain.handle("terminal:list", (event) => (trusted(event) ? registry.list() : []));
  ipcMain.handle("terminal:replay", (event, id) => (trusted(event) ? registry.replay(id) : null));

  return { killAll: () => registry.killAll() };
}

module.exports = { setupTerminals, loadPty };
