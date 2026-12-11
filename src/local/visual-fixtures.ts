import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A tiny web app with planted UI bugs, for the visual check's tests and its eval
 * (`pnpm eval:visual`). Each page is either a bug a typecheck and unit tests would miss, or a
 * healthy page the check must not flag. Kept out of the plugin's bundle.
 */

export interface FixturePage {
  path: string;
  /** What's wrong with it, in words; null for a healthy page. */
  bug: string | null;
  status?: number;
  html: string;
}

const page = (body: string, head = "") => `<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title><style>body{font:16px system-ui;margin:40px;color:#111;background:#fafafa}.card{padding:16px;border:1px solid #ccc;border-radius:8px;margin:8px 0;background:#fff}</style>${head}</head><body>${body}</body></html>`;
const content = `<h1>Listening stats</h1><div class="card"><h2>Top artist</h2><p>Someone you played 412 times.</p></div><div class="card"><h2>Minutes listened</h2><p>21,040 minutes this year.</p></div>`;

export const FIXTURE_PAGES: FixturePage[] = [
  { path: "/clean", bug: null, html: page(content) },
  { path: "/broken-image", bug: null, html: page(`${content}<img src="/missing-logo.png" alt="">`) },
  { path: "/slow-data", bug: null, html: page(`<h1>Listening stats</h1><div id="out" class="card">Loading</div><script>fetch("/api/slow").then(r=>r.text()).then(t=>{document.getElementById("out").textContent=t})</script>`) },
  { path: "/blank", bug: "renders an empty page", html: page("") },
  { path: "/render-crash", bug: "the render throws before anything shows", html: page(`<div id="root"></div><script>const data = undefined; document.getElementById("root").innerHTML = data.items.map(i => "<p>" + i + "</p>").join("");</script>`) },
  { path: "/late-error", bug: "an uncaught error after the page looks fine", html: page(`${content}<script>setTimeout(() => { throw new Error("Cannot read properties of null (reading 'minutes')") }, 50)</script>`) },
  { path: "/console-error", bug: "the app logs an error (a failed data load)", html: page(`${content}<script>console.error("Failed to load the user's year: 401 Unauthorized")</script>`) },
  { path: "/rejected-promise", bug: "an unhandled promise rejection", html: page(`${content}<script>Promise.reject(new Error("supabase: JWT expired"))</script>`) },
  { path: "/server-error", bug: "the page answers 500", status: 500, html: page("<h1>Internal Server Error</h1>") },
  { path: "/missing-route", bug: "the route doesn't exist (404)", status: 404, html: page("<h1>404</h1><p>This page could not be found.</p>") },
  { path: "/hidden-body", bug: "CSS hides the whole page", html: page(content, "<style>body{display:none}</style>") },
  { path: "/invisible-text", bug: "text the same color as the background", html: page(content, "<style>body,.card,h1,h2,p{color:#fafafa !important;background:#fafafa !important;border-color:#fafafa !important}</style>") },
];

export interface FixtureServer {
  url: string;
  close(): Promise<void>;
  /** Swaps a page's HTML, to test change detection. */
  set(path: string, html: string): void;
}

export async function startFixtureServer(pages: FixturePage[] = FIXTURE_PAGES): Promise<FixtureServer> {
  const byPath = new Map(pages.map((p) => [p.path, { ...p }]));
  const server = http.createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    if (url === "/api/slow") {
      setTimeout(() => res.end("21,040 minutes this year."), 400);
      return;
    }
    const p = byPath.get(url);
    if (!p) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(p.status ?? 200, { "content-type": "text/html; charset=utf-8" });
    res.end(p.html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
    set: (path, html) => {
      const p = byPath.get(path);
      if (p) p.html = html;
      else byPath.set(path, { path, bug: null, html });
    },
  };
}

export const fixtureContent = content;
export const fixturePage = page;
