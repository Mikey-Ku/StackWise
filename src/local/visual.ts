import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { STATE_DIR } from "@/engine/names";
import { packageManager } from "@/mcp/done";

/**
 * The visual check: start the project's web app, open each page in headless Chrome, and fail when
 * a page doesn't load, throws, logs an error or shows nothing. Each page's screenshot is saved,
 * with the last one that passed, so the agent can open both and see what changed. A typecheck and
 * tests pass happily on a blank page; this is the check that looks.
 *
 * It talks to Chrome over the DevTools protocol with Node's own WebSocket, so it adds no
 * dependency and fits in the plugin's one file. Pure parts (what to run, where Chrome is, reading
 * a server's address, the report) are exported for tests; `runVisual` does the work.
 */

export const VISUAL_DIR = path.join(STATE_DIR, "visual");
const CONFIG_FILE = path.join(STATE_DIR, "visual.json");
const READY_TIMEOUT_MS = 120_000;
const PAGE_TIMEOUT_MS = 60_000;
const SETTLE_MS = 700;
const VIEWPORT = { width: 1280, height: 800 };
/**
 * A screenshot where this share of pixels is one color shows nothing. Kept near 1: a sparse page
 * (a short error message, a small login form) is still over 99% background.
 */
const UNIFORM_SHARE = 0.9995;
/** Below this share of changed pixels, a page counts as unchanged. */
const CHANGE_FLOOR = 0.01;

/** Dependencies that mean "this is a web app with a dev server". */
const WEB_DEPS = ["next", "vite", "react-scripts", "astro", "nuxt", "@sveltejs/kit", "@remix-run/dev", "gatsby", "@angular/cli", "parcel", "webpack-dev-server", "@vue/cli-service"];

export interface VisualConfig {
  /** The command that starts the dev server, or null to use `url` as it is. */
  command: string | null;
  /** The address to open, when known in advance; otherwise read from the server's output. */
  url: string | null;
  /** Paths to open, starting with "/". */
  pages: string[];
  readyTimeoutMs: number;
}

type Read = (file: string) => string;
type Exists = (file: fs.PathLike) => boolean;

const cleanPages = (pages: unknown): string[] => {
  const list = Array.isArray(pages) ? pages.filter((p): p is string => typeof p === "string" && p.startsWith("/")) : [];
  return list.length ? [...new Set(list)].slice(0, 12) : ["/"];
};

/**
 * What the visual check would run in a project, or null when it doesn't apply. Order: off by
 * STACKWISE_VISUAL=off; then `.stackwise/visual.json` ({ command?, url?, pages?, readyTimeoutMs?,
 * off? }); then a package.json with a dev script and a web framework.
 */
export function visualConfig(dir: string, env: Record<string, string | undefined> = process.env, read: Read = (f) => fs.readFileSync(f, "utf8"), exists: Exists = fs.existsSync): VisualConfig | null {
  if (env.STACKWISE_VISUAL === "off") return null;
  let own: Record<string, unknown> | null = null;
  try {
    own = JSON.parse(read(path.join(dir, CONFIG_FILE))) as Record<string, unknown>;
  } catch {
    own = null;
  }
  if (own?.off === true) return null;
  let pkg: { scripts?: Record<string, unknown>; dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> } = {};
  try {
    pkg = JSON.parse(read(path.join(dir, "package.json")));
  } catch {
    pkg = {};
  }
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const web = WEB_DEPS.some((d) => d in deps);
  const dev = typeof pkg.scripts?.dev === "string" ? "dev" : typeof pkg.scripts?.start === "string" && web ? "start" : null;
  const readyTimeoutMs = typeof own?.readyTimeoutMs === "number" && own.readyTimeoutMs > 0 ? Math.min(own.readyTimeoutMs, 600_000) : READY_TIMEOUT_MS;
  const url = typeof own?.url === "string" && /^https?:\/\//.test(own.url) ? own.url.replace(/\/$/, "") : null;
  const command = typeof own?.command === "string" && own.command.trim() ? own.command.trim() : !url && web && dev ? `${packageManager(dir, exists)} run ${dev}` : null;
  if (!own && !(web && dev)) return null;
  if (!command && !url) return null;
  return { command, url, pages: cleanPages(own?.pages), readyTimeoutMs };
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** The first local address a dev server printed ("Local: http://localhost:3000"), or null. */
export function findUrl(output: string): string | null {
  const m = output.replace(ANSI, "").match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?/);
  if (!m) return null;
  return m[0].replace("0.0.0.0", "127.0.0.1").replace("[::]", "[::1]");
}

/** Where Chrome (or Chromium, Edge, Brave, or Playwright's Chromium) might be, most likely first. */
export function chromeCandidates(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string, list: (dir: string) => string[]): string[] {
  const found: string[] = [];
  if (env.STACKWISE_CHROME) found.push(env.STACKWISE_CHROME);
  const playwright = (cache: string, inner: string[]) => {
    const dirs = list(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const d of dirs) for (const i of inner) found.push(path.join(cache, d, i));
  };
  if (platform === "darwin") {
    found.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    );
    playwright(path.join(home, "Library/Caches/ms-playwright"), [
      "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    ]);
  } else if (platform === "win32") {
    const pf = [env["PROGRAMFILES"], env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean) as string[];
    for (const root of pf) found.push(path.join(root, "Google/Chrome/Application/chrome.exe"), path.join(root, "Microsoft/Edge/Application/msedge.exe"));
  } else {
    found.push("/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge");
    playwright(path.join(home, ".cache/ms-playwright"), ["chrome-linux64/chrome", "chrome-linux/chrome"]);
  }
  return found;
}

export function findChrome(env: Record<string, string | undefined> = process.env): string | null {
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  return chromeCandidates(process.platform, env, os.homedir(), list).find((p) => fs.existsSync(p)) ?? null;
}

/** A file name for a page's screenshot: "/" is "home", "/blog/first" is "blog-first". */
export function pageSlug(page: string): string {
  const s = page
    .replace(/[?#].*$/, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .slice(0, 60);
  return s || "home";
}

export interface PageResult {
  page: string;
  url: string;
  /** The HTTP status of the page itself. */
  status: number | null;
  /** What fails the check: navigation errors, uncaught errors, console errors, a bad status. */
  errors: string[];
  /** Worth knowing, never failing: resources that didn't load. */
  warnings: string[];
  /** The page shows nothing: one color across the screenshot, or no visible text or elements. */
  blank: boolean;
  /** Share of pixels changed since the last good screenshot, or null with none to compare. */
  changed: number | null;
  /** Project-relative paths. */
  screenshot: string | null;
  lastGood: string | null;
}

export interface VisualResult {
  ok: boolean;
  /** Why the check didn't run (not a failure). */
  skipped?: string;
  /** Why it couldn't check the pages (a failure: the app didn't start). */
  error?: string;
  url?: string;
  pages: PageResult[];
}

export const pageFailed = (p: PageResult) => p.errors.length > 0 || p.blank || (p.status !== null && p.status >= 400);

const pct = (share: number) => `${Math.round(share * 1000) / 10}%`;

/** What the agent (or a person) reads. Short, with the screenshots' paths so they can be opened. */
export function visualReport(result: VisualResult): string {
  if (result.skipped) return `Visual check skipped: ${result.skipped}`;
  if (result.error) return `Visual check failed: ${result.error}`;
  const lines: string[] = [];
  const failed = result.pages.filter(pageFailed);
  lines.push(failed.length ? `Visual check failed on ${failed.length} of ${result.pages.length} page${result.pages.length === 1 ? "" : "s"} (${result.url}).` : `Visual check passed: ${result.pages.length} page${result.pages.length === 1 ? "" : "s"} (${result.url}).`);
  for (const p of result.pages) {
    const problems: string[] = [];
    if (p.status !== null && p.status >= 400) problems.push(`answered HTTP ${p.status}`);
    if (p.blank) problems.push("shows nothing (blank screenshot)");
    for (const e of p.errors.slice(0, 4)) problems.push(e);
    if (p.errors.length > 4) problems.push(`and ${p.errors.length - 4} more errors`);
    lines.push(`${pageFailed(p) ? "FAIL" : "ok"} ${p.page}${problems.length ? `: ${problems.join("; ")}` : ""}`);
    if (p.warnings.length) lines.push(`  warnings: ${p.warnings.slice(0, 3).join("; ")}${p.warnings.length > 3 ? ` (+${p.warnings.length - 3})` : ""}`);
    if (p.screenshot) {
      const change = p.changed === null ? "" : p.changed < CHANGE_FLOOR ? ", unchanged since the last good run" : `, ${pct(p.changed)} of pixels changed since the last good run (${p.lastGood})`;
      lines.push(`  screenshot: ${p.screenshot}${change}`);
    }
  }
  if (result.pages.some((p) => p.screenshot)) lines.push("Open the screenshots with Read to see the pages; compare with the last good ones when a page changed more than you meant it to.");
  return lines.join("\n");
}

/* ---------------------------------------------------------------- the dev server */

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "manual" });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

function killGroup(child: ChildProcess) {
  if (child.exitCode !== null || !child.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  setTimeout(() => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      // Already gone.
    }
  }, 2000).unref();
}

export interface Server {
  url: string;
  stop(): void;
}

/** Starts the dev server and waits until it answers. Throws with its last output when it can't. */
export async function startServer(config: VisualConfig, cwd: string): Promise<Server> {
  if (!config.command) {
    if (config.url && (await answers(config.url))) return { url: config.url, stop: () => {} };
    throw new Error(`nothing answers at ${config.url}`);
  }
  const port = await freePort();
  const child = spawn(config.command, { cwd, shell: true, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PORT: String(port), BROWSER: "none", FORCE_COLOR: "0", NO_COLOR: "1", CI: "1" } });
  let output = "";
  child.stdout?.on("data", (d) => (output += String(d)));
  child.stderr?.on("data", (d) => (output += String(d)));
  const stop = () => killGroup(child);
  const deadline = Date.now() + config.readyTimeoutMs;
  try {
    while (Date.now() < deadline) {
      const url = config.url ?? findUrl(output) ?? (Date.now() > deadline - config.readyTimeoutMs / 2 ? `http://localhost:${port}` : null);
      if (url && (await answers(url))) return { url, stop };
      if (child.exitCode !== null) {
        // It may have exited because the app's dev server is already running; use that one.
        const other = findUrl(output);
        if (other && (await answers(other))) return { url: other, stop };
        throw new Error(`\`${config.command}\` exited (code ${child.exitCode}) before the app answered. Its last lines:\n${tailOf(output)}`);
      }
      await sleep(400);
    }
    throw new Error(`the app didn't answer within ${Math.round(config.readyTimeoutMs / 1000)}s of \`${config.command}\`. Its last lines:\n${tailOf(output)}`);
  } catch (error) {
    stop();
    throw error;
  }
}

const tailOf = (text: string, n = 15) => text.replace(ANSI, "").trimEnd().split("\n").slice(-n).join("\n");

/* ---------------------------------------------------------------- Chrome over the DevTools protocol */

type Listener = (params: Record<string, unknown>) => void;

class Cdp {
  private id = 0;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<Listener>>();
  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: Record<string, unknown> };
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(msg.error.message));
        else p?.resolve(msg.result ?? {});
      } else if (msg.method) for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params ?? {});
    });
    ws.addEventListener("close", () => {
      for (const p of this.pending.values()) p.reject(new Error("Chrome closed the connection"));
      this.pending.clear();
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error(`couldn't connect to Chrome at ${url}`)), { once: true });
    });
    return new Cdp(ws);
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs = PAGE_TIMEOUT_MS): Promise<T> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} took over ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }
  on(method: string, fn: Listener): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(fn);
    this.listeners.set(method, set);
    return () => set.delete(fn);
  }
  close() {
    this.ws.close();
  }
}

interface Browser {
  port: number;
  stop(): void;
}

async function launchChrome(bin: string): Promise<Browser> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-chrome-"));
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--hide-scrollbars",
    "--mute-audio",
    "--disable-extensions",
    "--disable-background-networking",
    "--force-color-profile=srgb",
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
  const stop = () => {
    child.kill("SIGKILL");
    setTimeout(() => fs.rmSync(profile, { recursive: true, force: true }), 300).unref();
  };
  let err = "";
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome didn't start within 20s:\n${tailOf(err)}`)), 20_000);
    child.stderr?.on("data", (d) => {
      err += String(d);
      const m = err.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited (code ${code}):\n${tailOf(err)}`));
    });
  }).catch((e) => {
    stop();
    throw e;
  });
  return { port, stop };
}

async function newTab(port: number): Promise<Cdp> {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
  const target = (await res.json()) as { webSocketDebuggerUrl: string };
  return Cdp.connect(target.webSocketDebuggerUrl);
}

const remoteText = (o: { value?: unknown; description?: string; unserializableValue?: string }) => (o.value !== undefined ? (typeof o.value === "string" ? o.value : JSON.stringify(o.value)) : (o.description ?? o.unserializableValue ?? ""));
const short = (s: string, n = 220) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}...` : one;
};

/** Runs in the page after it settles: visible text and elements, and a dev error overlay if one is up. */
const PAGE_FACTS = `(() => {
  const b = document.body;
  let visible = 0;
  if (b) for (const el of b.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) continue;
    if (++visible > 40) break;
  }
  const portal = document.querySelector("nextjs-portal");
  const nextError = !!(portal && portal.shadowRoot && portal.shadowRoot.querySelector("[data-nextjs-dialog], [data-nextjs-dialog-overlay]"));
  const overlay = !!document.querySelector("vite-error-overlay, #webpack-dev-server-client-overlay") || nextError;
  return { text: b ? b.innerText.trim().length : 0, visible, overlay };
})()`;

/** Runs in a blank tab: how uniform a screenshot is, and how much of it differs from another. */
const IMAGE_FACTS = (shot: string, before: string | null) => `(async () => {
  const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("bad image")); i.src = src; });
  const pixels = (img) => { const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const x = c.getContext("2d"); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
  const a = await load("data:image/png;base64,${shot}");
  const pa = pixels(a);
  let same = 0;
  const r0 = pa[0], g0 = pa[1], b0 = pa[2];
  const n = pa.length / 4;
  for (let i = 0; i < pa.length; i += 4) if (Math.abs(pa[i] - r0) < 8 && Math.abs(pa[i + 1] - g0) < 8 && Math.abs(pa[i + 2] - b0) < 8) same++;
  let changed = null;
  ${before ? `try {
    const b = await load("data:image/png;base64,${before}");
    if (b.width !== a.width || b.height !== a.height) changed = 1;
    else { const pb = pixels(b); let d = 0; for (let i = 0; i < pa.length; i += 4) if (Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2])) > 48) d++; changed = d / n; }
  } catch { changed = null; }` : ""}
  return { uniform: same / n, changed };
})()`;

async function settle(cdp: Cdp, inflight: () => number, maxMs: number) {
  const end = Date.now() + maxMs;
  let quietSince = Date.now();
  while (Date.now() < end) {
    if (inflight() > 0) quietSince = Date.now();
    else if (Date.now() - quietSince >= SETTLE_MS) return;
    await sleep(100);
  }
  void cdp;
}

async function checkPage(port: number, images: Cdp, base: string, page: string, dir: string): Promise<PageResult> {
  const url = new URL(page, `${base}/`).toString();
  const slug = pageSlug(page);
  const result: PageResult = { page, url, status: null, errors: [], warnings: [], blank: false, changed: null, screenshot: null, lastGood: null };
  const cdp = await newTab(port);
  try {
    let frameId: string | null = null;
    let loaded = false;
    const requests = new Set<string>();
    cdp.on("Runtime.exceptionThrown", (p) => {
      const d = p.exceptionDetails as { text?: string; exception?: { description?: string } };
      result.errors.push(`uncaught error: ${short(d.exception?.description?.split("\n")[0] ?? d.text ?? "unknown")}`);
    });
    cdp.on("Runtime.consoleAPICalled", (p) => {
      if (p.type !== "error" && p.type !== "assert") return;
      const args = (p.args as { value?: unknown; description?: string }[]) ?? [];
      result.errors.push(`console.error: ${short(args.map(remoteText).join(" "))}`);
    });
    cdp.on("Log.entryAdded", (p) => {
      const e = p.entry as { level: string; source: string; text: string; url?: string };
      if (e.level !== "error") return;
      if (e.source === "network") {
        // The page's own status is reported once, as its status; a missing favicon is noise.
        if (e.url === url || /\/favicon\.ico(\?|$)/.test(e.url ?? "")) return;
        result.warnings.push(short(`${e.text}${e.url ? ` (${e.url})` : ""}`, 160));
      }
      else if (e.source !== "console-api") result.errors.push(`${e.source}: ${short(e.text)}`);
    });
    cdp.on("Network.requestWillBeSent", (p) => requests.add(p.requestId as string));
    cdp.on("Network.loadingFinished", (p) => requests.delete(p.requestId as string));
    cdp.on("Network.loadingFailed", (p) => {
      requests.delete(p.requestId as string);
      if (p.type !== "Document" && !p.canceled) result.warnings.push(short(`${p.type ?? "request"} failed: ${p.errorText}`, 160));
    });
    cdp.on("Network.responseReceived", (p) => {
      if (p.type === "Document" && (frameId === null || p.frameId === frameId) && result.status === null) result.status = (p.response as { status: number }).status;
    });
    cdp.on("Page.loadEventFired", () => (loaded = true));
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
    const nav = await cdp.send<{ frameId: string; errorText?: string }>("Page.navigate", { url });
    frameId = nav.frameId;
    if (nav.errorText) {
      result.errors.push(`couldn't open the page: ${nav.errorText}`);
      return result;
    }
    const end = Date.now() + PAGE_TIMEOUT_MS;
    while (!loaded && Date.now() < end) await sleep(100);
    if (!loaded) result.errors.push(`the page didn't finish loading within ${PAGE_TIMEOUT_MS / 1000}s`);
    await settle(cdp, () => requests.size, 15_000);
    const facts = await cdp.send<{ result: { value?: { text: number; visible: number; overlay: boolean } } }>("Runtime.evaluate", { expression: PAGE_FACTS, returnByValue: true });
    const f = facts.result.value ?? { text: 0, visible: 0, overlay: false };
    if (f.overlay) result.errors.push("the dev server's error overlay is showing");
    const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    const out = path.join(dir, VISUAL_DIR);
    fs.mkdirSync(out, { recursive: true });
    const shotRel = path.join(VISUAL_DIR, `${slug}.png`);
    const goodRel = path.join(VISUAL_DIR, `${slug}.last-good.png`);
    fs.writeFileSync(path.join(dir, shotRel), Buffer.from(shot.data, "base64"));
    result.screenshot = shotRel;
    const goodPath = path.join(dir, goodRel);
    const before = fs.existsSync(goodPath) ? fs.readFileSync(goodPath).toString("base64") : null;
    if (before) result.lastGood = goodRel;
    const img = await images.send<{ result: { value?: { uniform: number; changed: number | null } } }>("Runtime.evaluate", { expression: IMAGE_FACTS(shot.data, before), returnByValue: true, awaitPromise: true });
    const iv = img.result.value;
    result.blank = (iv ? iv.uniform >= UNIFORM_SHARE : false) || (f.text === 0 && f.visible < 2);
    result.changed = iv?.changed ?? null;
    return result;
  } catch (error) {
    result.errors.push(`check error: ${(error as Error).message}`);
    return result;
  } finally {
    cdp.close();
  }
}

/** Opens each page against an app that's already up. Saves screenshots under the project's .stackwise/visual. */
export async function checkPages(base: string, pages: string[], dir: string, chrome: string): Promise<PageResult[]> {
  const browser = await launchChrome(chrome);
  try {
    const images = await newTab(browser.port);
    try {
      await images.send("Runtime.enable");
      const results: PageResult[] = [];
      for (const page of pages) results.push(await checkPage(browser.port, images, base.replace(/\/$/, ""), page, dir));
      return results;
    } finally {
      images.close();
    }
  } finally {
    browser.stop();
  }
}

/** After a pass, the screenshots become the last good ones. */
function keepAsGood(dir: string, pages: PageResult[]) {
  for (const p of pages) {
    if (!p.screenshot) continue;
    try {
      fs.copyFileSync(path.join(dir, p.screenshot), path.join(dir, p.screenshot.replace(/\.png$/, ".last-good.png")));
    } catch {
      // Not keeping one only means the next run has nothing to compare with.
    }
  }
}

export async function runVisual(dir: string, env: Record<string, string | undefined> = process.env): Promise<VisualResult> {
  const config = visualConfig(dir, env);
  if (!config) return { ok: true, skipped: "no web app with a dev script here (add .stackwise/visual.json to set one)", pages: [] };
  if (typeof WebSocket === "undefined") return { ok: true, skipped: "it needs Node 22 or newer", pages: [] };
  const chrome = findChrome(env);
  if (!chrome) return { ok: true, skipped: "no Chrome, Chromium or Edge found (set STACKWISE_CHROME to one)", pages: [] };
  let server: Server;
  try {
    server = await startServer(config, dir);
  } catch (error) {
    return { ok: false, error: (error as Error).message, pages: [] };
  }
  try {
    const pages = await checkPages(server.url, config.pages, dir, chrome);
    const ok = !pages.some(pageFailed);
    if (ok) keepAsGood(dir, pages);
    return { ok, url: server.url, pages };
  } catch (error) {
    return { ok: false, error: (error as Error).message, url: server.url, pages: [] };
  } finally {
    server.stop();
  }
}

/** `node stackwise.mjs visual [folder]`: prints the report, exits 1 on a failure. */
export async function visualCli(folder: string | undefined) {
  const dir = path.resolve(folder ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  let code = 0;
  try {
    const result = await runVisual(dir);
    process.stdout.write(`${visualReport(result)}\n`);
    code = result.ok ? 0 : 1;
  } catch (error) {
    process.stdout.write(`Visual check failed: ${(error as Error).message}\n`);
    code = 1;
  }
  process.exit(code);
}
