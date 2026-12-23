import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { indexCatalog } from "@/engine/evaluate";
import { packageIndex } from "@/engine/guard";
import { pairCoverage } from "@/engine/integrity";
import { createRegistry } from "@/mcp/registry";
import { createStackWiseServer } from "@/mcp/server";
import { args, projectCatalog, ROOT } from "./lib";

/**
 * `pnpm stats`: counts what StackWise is made of and writes docs/NUMBERS.md, so every number the
 * README quotes comes from a file a script wrote, not from prose. Free and offline: it reads data/,
 * starts the MCP server in memory, and runs the test suite once (`--skip-tests` leaves that out).
 */

async function mcpToolCount(): Promise<number> {
  const catalog = projectCatalog();
  const index = indexCatalog(catalog);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-stats-"));
  try {
    const server = createStackWiseServer({ index: () => index, registry: createRegistry(home), planId: () => null, stackwiseRoot: ROOT, where: "app" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "stats", version: "1.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const { tools } = await client.listTools();
    await client.close();
    return tools.length;
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function testRun(): { passed: number; failed: number; files: number } {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-stats-")), "vitest.json");
  try {
    execFileSync("pnpm", ["exec", "vitest", "run", "--reporter=json", `--outputFile=${out}`], { cwd: ROOT, stdio: "ignore" });
  } catch {
    // A failing suite still writes the file; the counts below say what failed.
  }
  const json = JSON.parse(fs.readFileSync(out, "utf8")) as { numPassedTests: number; numFailedTests: number; testResults: unknown[] };
  return { passed: json.numPassedTests, failed: json.numFailedTests, files: json.testResults.length };
}

function count(dir: string, keep: (name: string) => boolean): number {
  return fs.readdirSync(path.join(ROOT, dir)).filter(keep).length;
}

async function main() {
  const flags = args();
  const catalog = projectCatalog();
  const index = indexCatalog(catalog);
  const full = catalog.options.filter((o) => o.coverage === "full");
  const facts = catalog.options.flatMap((o) => Object.values(o.facts));
  const sources = new Set(facts.map((f) => f.source));
  const drafts = facts.filter((f) => f.status === "draft").length;
  const pairs = pairCoverage(catalog);
  const packages = packageIndex(index);
  const guarded = new Set([...packages.values()].flat().map((o) => o.id));
  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, "plugin/hooks/hooks.json"), "utf8")) as { hooks: Record<string, unknown[]> };
  const tools = await mcpToolCount();
  const tests = flags["skip-tests"] ? null : testRun();

  const rows: [string, string, string][] = [
    ["Services in the catalog", String(catalog.options.length), "`data/options/*.json`"],
    ["Fully researched services", String(full.length), "options with `coverage: \"full\"`"],
    ["Parts of an app (slots)", String(catalog.slots.length), "`data/slots.json`"],
    ["Facts, each with a source URL, a date and a status", String(facts.length), "every `facts` entry in `data/options/`"],
    ["Unique source pages behind those facts", String(sources.size), "distinct `source` URLs"],
    ["Facts still `draft` (not yet checked by a person)", `${drafts} of ${facts.length}`, "`status` on each fact"],
    ["Fact types", String(Object.keys(catalog.facts).length), "`data/facts.json`"],
    ["Questions a beginner can be asked", String(catalog.needs.length), "`data/needs.json`"],
    ["Rules", `${catalog.capabilityRules.length + catalog.productRules.length} (${catalog.capabilityRules.length} capability, ${catalog.productRules.length} product)`, "`data/rules/`"],
    ["Rule and service combinations the data check evaluates", String(pairs.checked), "`pairCoverage` in `src/engine/integrity.ts`"],
    ["Of those, combinations with no verdict (\"unknown\")", String(pairs.gaps.length), "the same walk; CI fails if this is not 0"],
    ["MCP tools", String(tools), "`listTools` on `createStackWiseServer`"],
    ["npm packages the install guard maps to a service", `${packages.size} (across ${guarded.size} services)`, "`packageIndex` in `src/engine/guard.ts`"],
    ["Claude Code plugin hooks", String(Object.keys(hooks.hooks).length), "`plugin/hooks/hooks.json`"],
    ["Plugin skills and agents", `${count("plugin/skills", () => true)} skills, ${count("plugin/agents", (n) => n.endsWith(".md"))} agent`, "`plugin/skills/`, `plugin/agents/`"],
  ];
  if (tests) rows.push(["Tests passing", `${tests.passed} of ${tests.passed + tests.failed}, in ${tests.files} files`, "`vitest run` (the same suite CI runs)"]);

  const lines = [
    "# StackWise in numbers",
    "",
    `Written by \`pnpm stats\` on ${new Date().toISOString().slice(0, 10)}. Do not edit by hand: rerun the command after changing data, tools or tests.`,
    "",
    "| What | Count | Where it comes from |",
    "|---|---|---|",
    ...rows.map((r) => `| ${r.join(" | ")} |`),
    "",
    "Measured results (not counts) are in their own files: the visual check in [evals/visual/results.md](../evals/visual/results.md), the repo reader in [evals/repo-import/RESULTS.md](../evals/repo-import/RESULTS.md) (provisional until its labels are reviewed). The agent eval with and without StackWise has not had a real run yet; see [EVAL-AGENTS.md](EVAL-AGENTS.md).",
    "",
  ];
  const file = path.join(ROOT, "docs", "NUMBERS.md");
  fs.writeFileSync(file, lines.join("\n"));
  console.log(lines.join("\n"));
  console.log(`Wrote ${path.relative(ROOT, file)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
