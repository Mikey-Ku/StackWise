// Runs in the page before StackWise loads, with no access to Node beyond Electron's own bridge.
// It marks the page as being inside the Mac app, so the top bars leave room for the window's
// traffic lights and can be dragged (globals.css and shell.css read data-desktop), and relays
// whether the window is in full screen, where macOS hides the traffic lights and that room goes.
//
// It also hands StackWise's own page (and only that origin) a narrow bridge to the terminal pane,
// window.stackwiseTerminal: start a shell or a Claude Code session in a folder, type into it,
// resize it, close it. The page never names a program or passes an environment; main checks the
// folder (terminal-core.cjs) and the sender again on every call.
const { contextBridge, ipcRenderer } = require("electron");

const ORIGIN = "http://127.0.0.1:4310";

document.addEventListener("DOMContentLoaded", () => {
  document.documentElement.dataset.desktop = "mac";
});
ipcRenderer.on("fullscreen", (_event, on) => {
  document.documentElement?.toggleAttribute("data-fullscreen", Boolean(on));
});

if (window.location.origin === ORIGIN) {
  /** One listener per channel, fanned out to the page's callbacks, so nothing leaks per terminal. */
  const listeners = { data: new Set(), exit: new Set() };
  ipcRenderer.on("terminal:data", (_event, payload) => listeners.data.forEach((cb) => cb(payload)));
  ipcRenderer.on("terminal:exit", (_event, payload) => listeners.exit.forEach((cb) => cb(payload)));
  const subscribe = (set) => (cb) => {
    if (typeof cb !== "function") return () => undefined;
    set.add(cb);
    return () => set.delete(cb);
  };

  contextBridge.exposeInMainWorld("stackwiseTerminal", {
    /** { kind: "shell" | "claude", cwd, cols, rows } -> { session } or { error } */
    create: (request) => ipcRenderer.invoke("terminal:create", { kind: request?.kind, cwd: request?.cwd, cols: request?.cols, rows: request?.rows }),
    write: (id, data) => ipcRenderer.send("terminal:write", String(id), String(data)),
    resize: (id, cols, rows) => ipcRenderer.send("terminal:resize", String(id), Number(cols), Number(rows)),
    kill: (id) => ipcRenderer.invoke("terminal:kill", String(id)),
    list: () => ipcRenderer.invoke("terminal:list"),
    /** What a terminal printed lately, for showing it again after the page changed. */
    replay: (id) => ipcRenderer.invoke("terminal:replay", String(id)),
    onData: subscribe(listeners.data),
    onExit: subscribe(listeners.exit),
  });
}
