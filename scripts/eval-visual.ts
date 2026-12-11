import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkPages, findChrome, pageFailed } from "@/local/visual";
import { FIXTURE_PAGES, startFixtureServer } from "@/local/visual-fixtures";

/**
 * `pnpm eval:visual`: runs the visual check on the planted-bug app in `src/local/visual-fixtures.ts`
 * and writes how many bugs it caught and how many healthy pages it wrongly failed to
 * evals/visual/results.md. Free: a local server and headless Chrome, no model calls.
 */

async function main() {
  const chrome = findChrome();
  if (!chrome || typeof WebSocket === "undefined") {
    console.error("Needs Chrome (or STACKWISE_CHROME) and Node 22 or newer.");
    process.exit(1);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-visual-"));
  const srv = await startFixtureServer();
  const started = Date.now();
  const results = await checkPages(srv.url, FIXTURE_PAGES.map((p) => p.path), dir, chrome);
  const seconds = (Date.now() - started) / 1000;
  await srv.close();
  const rows = FIXTURE_PAGES.map((f) => {
    const r = results.find((x) => x.page === f.path)!;
    const failed = pageFailed(r);
    const why = [r.status !== null && r.status >= 400 ? `HTTP ${r.status}` : "", r.blank ? "blank" : "", ...r.errors.map((e) => e.split(":")[0])].filter(Boolean);
    return { f, failed, right: failed === (f.bug !== null), why: [...new Set(why)].join(", ") };
  });
  const bugs = rows.filter((r) => r.f.bug);
  const healthy = rows.filter((r) => !r.f.bug);
  const caught = bugs.filter((r) => r.failed).length;
  const falseAlarms = healthy.filter((r) => r.failed).length;
  const lines = [
    "# Visual check eval",
    "",
    `Run ${new Date().toISOString().slice(0, 10)} with \`pnpm eval:visual\` (${path.basename(chrome)}, ${seconds.toFixed(1)}s for ${rows.length} pages).`,
    "",
    `- Planted bugs caught: **${caught} of ${bugs.length}**`,
    `- Healthy pages wrongly failed: **${falseAlarms} of ${healthy.length}**`,
    "",
    "| Page | Planted bug | Check result | Caught by |",
    "|---|---|---|---|",
    ...rows.map((r) => `| \`${r.f.path}\` | ${r.f.bug ?? "none (healthy)"} | ${r.failed ? "failed" : "passed"}${r.right ? "" : " (wrong)"} | ${r.why || "-"} |`),
    "",
    "Each page is a bug that a typecheck and unit tests pass. The pages are small on purpose; this measures whether each kind of failure is seen, not how often it happens in real apps.",
    "",
  ];
  const out = path.join(process.cwd(), "evals/visual/results.md");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, lines.join("\n"));
  console.log(lines.slice(4, 6).join("\n"));
  console.log(`Wrote ${path.relative(process.cwd(), out)}`);
  process.exit(caught === bugs.length && falseAlarms === 0 ? 0 : 1);
}

void main();
