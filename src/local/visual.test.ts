import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkLabel, doneChecks, failReason, VISUAL_CHECK, visualCommand } from "@/mcp/done";
import { checkPages, chromeCandidates, findChrome, findUrl, pageFailed, pageSlug, runVisual, startServer, visualConfig, visualReport, type PageResult } from "./visual";
import { FIXTURE_PAGES, fixtureContent, fixturePage, startFixtureServer } from "./visual-fixtures";

const files = (map: Record<string, string>) => ({
  read: (f: string) => {
    const key = Object.keys(map).find((k) => f.endsWith(k));
    if (key === undefined) throw new Error("ENOENT");
    return map[key];
  },
  exists: (f: unknown) => Object.keys(map).some((k) => String(f).endsWith(k)),
});

const nextApp = JSON.stringify({ scripts: { dev: "next dev", test: "vitest" }, dependencies: { next: "16.0.0", react: "19.0.0" } });

describe("visualConfig", () => {
  it("runs a web app's dev script with its package manager", () => {
    const fx = files({ "/package.json": nextApp, "/pnpm-lock.yaml": "" });
    expect(visualConfig("/p", {}, fx.read, fx.exists)).toEqual({ command: "pnpm run dev", url: null, pages: ["/"], readyTimeoutMs: 120_000 });
  });

  it("leaves a project without a web framework alone, and STACKWISE_VISUAL=off turns it off", () => {
    const lib = files({ "/package.json": JSON.stringify({ scripts: { dev: "tsx watch src" }, dependencies: { zod: "4" } }) });
    expect(visualConfig("/p", {}, lib.read, lib.exists)).toBeNull();
    const fx = files({ "/package.json": nextApp });
    expect(visualConfig("/p", { STACKWISE_VISUAL: "off" }, fx.read, fx.exists)).toBeNull();
  });

  it("takes .stackwise/visual.json first: a running app's address, its pages, or off", () => {
    const own = files({ "/package.json": nextApp, "/.stackwise/visual.json": JSON.stringify({ url: "http://localhost:4000/", pages: ["/", "/wrapped", "nope", "/wrapped"] }) });
    expect(visualConfig("/p", {}, own.read, own.exists)).toEqual({ command: null, url: "http://localhost:4000", pages: ["/", "/wrapped"], readyTimeoutMs: 120_000 });
    const custom = files({ "/.stackwise/visual.json": JSON.stringify({ command: "python -m http.server", url: "http://127.0.0.1:8000" }) });
    expect(visualConfig("/p", {}, custom.read, custom.exists)?.command).toBe("python -m http.server");
    const off = files({ "/package.json": nextApp, "/.stackwise/visual.json": JSON.stringify({ off: true }) });
    expect(visualConfig("/p", {}, off.read, off.exists)).toBeNull();
  });
});

describe("findUrl", () => {
  it("reads the address dev servers print", () => {
    expect(findUrl("   ▲ Next.js 16.0.0\n   - Local:        http://localhost:3000\n")).toBe("http://localhost:3000");
    expect(findUrl("\u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5174\u001b[22m/\u001b[39m")).toBe("http://localhost:5174");
    expect(findUrl("Listening on http://0.0.0.0:8080")).toBe("http://127.0.0.1:8080");
    expect(findUrl("compiling...")).toBeNull();
  });
});

describe("chromeCandidates", () => {
  it("puts STACKWISE_CHROME first, then installed browsers, then Playwright's newest Chromium", () => {
    const list = (dir: string) => (dir.includes("ms-playwright") ? ["chromium-1217", "ffmpeg-1011", "chromium-1243"] : []);
    const found = chromeCandidates("darwin", { STACKWISE_CHROME: "/opt/chrome" }, "/Users/me", list);
    expect(found[0]).toBe("/opt/chrome");
    expect(found[1]).toContain("Google Chrome.app");
    const pw = found.filter((p) => p.includes("ms-playwright"));
    expect(pw[0]).toContain("chromium-1243");
    expect(chromeCandidates("linux", {}, "/home/me", () => [])).toContain("/usr/bin/google-chrome");
  });
});

it("names screenshots after the page", () => {
  expect(pageSlug("/")).toBe("home");
  expect(pageSlug("/blog/first-post?x=1")).toBe("blog-first-post");
});

describe("visualReport", () => {
  const good: PageResult = { page: "/", url: "http://localhost:3000/", status: 200, errors: [], warnings: [], blank: false, changed: 0.2, screenshot: ".stackwise/visual/home.png", lastGood: ".stackwise/visual/home.last-good.png" };
  it("says what failed and where the screenshots are", () => {
    const bad: PageResult = { ...good, page: "/wrapped", errors: ["uncaught error: TypeError: x is undefined"], changed: null, lastGood: null, screenshot: ".stackwise/visual/wrapped.png" };
    const text = visualReport({ ok: false, url: "http://localhost:3000", pages: [good, bad] });
    expect(text).toContain("failed on 1 of 2 pages");
    expect(text).toContain("FAIL /wrapped: uncaught error: TypeError");
    expect(text).toContain("20% of pixels changed since the last good run (.stackwise/visual/home.last-good.png)");
    expect(text).toContain("Open the screenshots with Read");
    expect(text).not.toMatch(/—/);
  });
  it("tells skips and failures to start apart", () => {
    expect(visualReport({ ok: true, skipped: "no Chrome found", pages: [] })).toBe("Visual check skipped: no Chrome found");
    expect(visualReport({ ok: false, error: "the app didn't answer", pages: [] })).toBe("Visual check failed: the app didn't answer");
    expect(pageFailed({ ...good, status: 500 })).toBe(true);
    expect(pageFailed({ ...good, blank: true })).toBe(true);
    expect(pageFailed(good)).toBe(false);
  });
});

describe("the done check and the visual check", () => {
  const visual = visualCommand("/plugin/server/stackwise.mjs", "/usr/bin/node");
  it("adds the visual check after the scripts for a web app, when the bundle is known", () => {
    const fx = files({ "/package.json": nextApp });
    expect(doneChecks("/p", {}, fx.read, fx.exists, visual).map((c) => c.command)).toEqual(["npm run test", visual]);
    expect(doneChecks("/p", {}, fx.read, fx.exists).map((c) => c.command)).toEqual(["npm run test"]);
    expect(doneChecks("/p", { STACKWISE_VISUAL: "off" }, fx.read, fx.exists, visual).map((c) => c.command)).toEqual(["npm run test"]);
  });
  it("turns `stackwise visual` in a loop's checks into the bundle's command", () => {
    const env = { STACKWISE_DONE_CHECKS: JSON.stringify(["npm test", VISUAL_CHECK]) };
    expect(doneChecks("/p", env, () => "{}", () => false, visual).map((c) => c.command)).toEqual(["npm test", visual]);
  });
  it("names the visual check in words", () => {
    expect(checkLabel(visual)).toBe("the visual check");
    expect(checkLabel("npm test")).toBe("`npm test`");
    expect(failReason([{ command: visual, ok: false, tail: "FAIL /" }], 1)).toContain("the visual check failed");
  });
});

const chrome = typeof WebSocket === "undefined" ? null : findChrome();

describe.skipIf(!chrome)("in headless Chrome", () => {
  it("fails every planted bug and passes every healthy page", { timeout: 120_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "visual-"));
    const srv = await startFixtureServer();
    try {
      const results = await checkPages(srv.url, FIXTURE_PAGES.map((p) => p.path), dir, chrome!);
      for (const fixture of FIXTURE_PAGES) {
        const r = results.find((x) => x.page === fixture.path)!;
        expect({ page: fixture.path, failed: pageFailed(r) }).toEqual({ page: fixture.path, failed: fixture.bug !== null });
      }
      expect(fs.existsSync(path.join(dir, ".stackwise/visual/clean.png"))).toBe(true);
      expect(results.find((r) => r.page === "/broken-image")!.warnings.join(" ")).toContain("missing-logo.png");
    } finally {
      await srv.close();
    }
  });

  it("keeps the last good screenshot and says how much a page changed since", { timeout: 120_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "visual-"));
    const srv = await startFixtureServer();
    try {
      fs.mkdirSync(path.join(dir, ".stackwise"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".stackwise/visual.json"), JSON.stringify({ url: srv.url, pages: ["/clean"] }));
      const first = await runVisual(dir, {});
      expect(first.ok).toBe(true);
      expect(first.pages[0].changed).toBeNull();
      expect(fs.existsSync(path.join(dir, ".stackwise/visual/clean.last-good.png"))).toBe(true);
      srv.set("/clean", fixturePage(`<div style="background:#1db954;color:#fff;padding:120px">${fixtureContent}</div>`));
      const second = await runVisual(dir, {});
      expect(second.ok).toBe(true);
      expect(second.pages[0].changed).toBeGreaterThan(0.1);
      expect(visualReport(second)).toContain("changed since the last good run");
    } finally {
      await srv.close();
    }
  });
});

describe("startServer", () => {
  it("starts a dev server, reads the address it prints, and stops it", { timeout: 30_000 }, async () => {
    const script = `require("http").createServer((q,s)=>s.end("ok")).listen(+process.env.PORT,"127.0.0.1",()=>console.log("  Local: http://127.0.0.1:"+process.env.PORT))`;
    const server = await startServer({ command: `node -e '${script}'`, url: null, pages: ["/"], readyTimeoutMs: 20_000 }, os.tmpdir());
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(server.url)).text()).toBe("ok");
    server.stop();
  });

  it("fails with the server's last lines when it exits", { timeout: 30_000 }, async () => {
    await expect(startServer({ command: `node -e 'console.error("Error: Cannot find module next"); process.exit(1)'`, url: null, pages: ["/"], readyTimeoutMs: 20_000 }, os.tmpdir())).rejects.toThrow(/exited \(code 1\)[\s\S]*Cannot find module next/);
  });
});
