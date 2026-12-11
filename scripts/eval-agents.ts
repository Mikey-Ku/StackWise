import fs from "node:fs";
import path from "node:path";
import { indexCatalog } from "@/engine/evaluate";
import { ADAPTERS, AGENT_IDS, ideasSchema, type AgentId } from "./eval-agents-core";
import { runEval } from "./eval-agents-run";
import { ROOT, args, projectCatalog } from "./lib";

/**
 * pnpm eval:agents [--dry-run] [--limit N] [--agents claude-code,codex,gemini,copilot]
 *                  [--budget-usd X] [--model M] [--max-turns N] [--run-cap-usd X]
 *                  [--timeout-min N] [--hand-check N] [--include-unreviewed] [--allow-unmetered] [--keep]
 *
 * Runs coding agents on the app ideas in evals/agents/ideas.json, each idea once without StackWise
 * and once with it, and scores every result with StackWise's rules. --dry-run uses a fake agent and
 * costs nothing; a real run needs --budget-usd. See docs/EVAL-AGENTS.md.
 */

const num = (value: string | boolean | undefined, name: string): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (typeof value !== "string" || !Number.isFinite(n) || n < 0) throw new Error(`--${name} needs a number.`);
  return n;
};

async function main() {
  const flags = args();
  const dryRun = Boolean(flags["dry-run"]);
  const agents = (typeof flags.agents === "string" ? flags.agents.split(",").map((a) => a.trim()) : ["claude-code"]) as AgentId[];
  const unknown = agents.filter((a) => !AGENT_IDS.includes(a));
  if (unknown.length) throw new Error(`Unknown agent ${unknown.join(", ")}. Agents: ${AGENT_IDS.join(", ")}.`);

  const ideasFile = path.join(ROOT, "evals", "agents", "ideas.json");
  const ideas = ideasSchema.parse(JSON.parse(fs.readFileSync(ideasFile, "utf8")));
  const index = indexCatalog(projectCatalog());
  for (const agent of agents) if (!ADAPTERS[agent].verified) console.log(`Note: ${ADAPTERS[agent].note}`);

  const result = await runEval({
    root: ROOT,
    index,
    ideas,
    agents,
    limit: num(flags.limit, "limit"),
    budgetUsd: num(flags["budget-usd"], "budget-usd"),
    runCapUsd: num(flags["run-cap-usd"], "run-cap-usd") ?? 0.5,
    model: typeof flags.model === "string" ? flags.model : dryRun ? undefined : "haiku",
    maxTurns: num(flags["max-turns"], "max-turns") ?? 30,
    dryRun,
    includeUnreviewed: Boolean(flags["include-unreviewed"]),
    allowUnmetered: Boolean(flags["allow-unmetered"]),
    keep: Boolean(flags.keep),
    timeoutMs: (num(flags["timeout-min"], "timeout-min") ?? 10) * 60_000,
    outDir: path.join(ROOT, "evals", "agents", "results"),
    date: new Date().toISOString().slice(0, 10),
    handCheckSize: num(flags["hand-check"], "hand-check") ?? 10,
    claudeBin: dryRun ? path.join(ROOT, "scripts", "eval-agents-fake.mjs") : undefined,
  });

  const rel = (file: string) => path.relative(ROOT, file);
  console.log(`\n${fs.readFileSync(result.files.summary, "utf8")}`);
  console.log(`Results: ${rel(result.files.jsonl)}\nSummary: ${rel(result.files.summary)}\nHand check: ${rel(result.files.handCheck)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
