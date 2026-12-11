import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CatalogIndex } from "@/engine/evaluate";
import {
  ADAPTERS,
  agentPrompt,
  conditionProblem,
  handCheckMarkdown,
  handCheckSample,
  ideaProblems,
  rowFrom,
  runMatrix,
  scoreWorkspace,
  STACK_FILE,
  summaryMarkdown,
  type AgentId,
  type AgentOutcome,
  type Idea,
  type RunRow,
  type Workspace,
} from "./eval-agents-core";

/**
 * The side-effect half of the agent eval: a temp folder per run, the agent's process, reading back
 * what it wrote, and the result files. `eval-agents.ts` is the command line around it; tests drive
 * it with the fake agent.
 */

export interface EvalOptions {
  /** The StackWise repo (for plugin/ and its bundled server). */
  root: string;
  index: CatalogIndex;
  ideas: Idea[];
  agents: AgentId[];
  limit?: number;
  /** Hard stop for the whole run, in dollars. Required unless it's a dry run. */
  budgetUsd?: number;
  /** The most one run may spend (Claude Code's --max-budget-usd). */
  runCapUsd: number;
  model?: string;
  maxTurns: number;
  dryRun: boolean;
  includeUnreviewed: boolean;
  /** Run agents that report no cost, which the budget can't count. */
  allowUnmetered: boolean;
  keep: boolean;
  timeoutMs: number;
  outDir: string;
  date: string;
  handCheckSize: number;
  /** The `claude` program; the dry run passes the fake. */
  claudeBin?: string;
  log?: (line: string) => void;
}

export interface EvalResult {
  rows: RunRow[];
  files: { jsonl: string; summary: string; handCheck: string };
  spentUsd: number;
  stoppedForBudget: boolean;
}

/** Why a set of options can't run, or null. Every refusal here is about not spending by accident. */
export function refusal(o: Pick<EvalOptions, "dryRun" | "budgetUsd" | "includeUnreviewed" | "allowUnmetered" | "agents" | "ideas" | "index">): string | null {
  const problems = ideaProblems(o.index, o.ideas);
  if (problems.length) return problems.join("\n");
  if (o.dryRun) return null;
  if (o.budgetUsd === undefined) return "A real run needs --budget-usd: the most the whole run may spend. Try --dry-run first; it costs nothing.";
  if (!o.includeUnreviewed && !o.ideas.some((i) => i.reviewed)) return "No idea is reviewed yet. Review evals/agents/ideas.json (set \"reviewed\": true), or pass --include-unreviewed.";
  const unmetered = o.agents.filter((a) => !ADAPTERS[a].reportsCost);
  if (unmetered.length && !o.allowUnmetered) return `${unmetered.map((a) => ADAPTERS[a].name).join(", ")} report no dollar cost, so --budget-usd can't stop them. Pass --allow-unmetered to run them anyway.`;
  return null;
}

function installed(bin: string): boolean {
  return spawnSync("which", [bin], { encoding: "utf8" }).status === 0;
}

/** The first free name for today's files: 2026-12-11, then 2026-12-11-2, ... */
function baseName(outDir: string, date: string, dryRun: boolean): string {
  const stem = dryRun ? `${date}.dry-run` : date;
  for (let n = 1; ; n++) {
    const name = n === 1 ? stem : `${stem}-${n}`;
    if (!fs.existsSync(path.join(outDir, `${name}.jsonl`))) return name;
  }
}

function readWorkspace(dir: string): Workspace {
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(dir, file), "utf8");
    } catch {
      return null;
    }
  };
  const installedPackages = new Set<string>();
  const modules = path.join(dir, "node_modules");
  try {
    for (const entry of fs.readdirSync(modules)) {
      if (entry.startsWith(".")) continue;
      if (entry.startsWith("@")) for (const sub of fs.readdirSync(path.join(modules, entry))) installedPackages.add(`${entry}/${sub}`);
      else installedPackages.add(entry);
    }
  } catch {
    // No node_modules: nothing was installed.
  }
  return { stackFile: read(STACK_FILE), packageJson: read("package.json"), installed: installedPackages };
}

function runAgent(bin: string, args: string[], cwd: string, env: Record<string, string>, timeoutMs: number): Promise<{ lines: string[]; exitCode: number | null; timedOut: boolean; stderr: string }> {
  return new Promise((resolve) => {
    // stdin ignored: headless `claude -p` otherwise waits for it. Its own process group, so a timeout ends everything it started.
    const child = spawn(bin, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-2000)));
    child.on("error", (error) => (stderr += error.message));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ lines: out.split("\n").filter(Boolean), exitCode: code, timedOut, stderr });
    });
  });
}

export async function runEval(o: EvalOptions): Promise<EvalResult> {
  const log = o.log ?? ((line: string) => console.log(line));
  const refused = refusal(o);
  if (refused) throw new Error(refused);

  const ideas = o.dryRun || o.includeUnreviewed ? o.ideas : o.ideas.filter((i) => i.reviewed);
  const specs = runMatrix(ideas, o.agents, o.limit);
  fs.mkdirSync(o.outDir, { recursive: true });
  const base = baseName(o.outDir, o.date, o.dryRun);
  const files = { jsonl: path.join(o.outDir, `${base}.jsonl`), summary: path.join(o.outDir, `${base}.md`), handCheck: path.join(o.outDir, `${base}.handcheck.md`) };
  fs.writeFileSync(files.jsonl, "");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-agent-eval-"));
  const pluginDir = path.join(o.root, "plugin");
  const serverPath = path.join(pluginDir, "server", "stackwise.mjs");
  const present = new Map<AgentId, boolean>(o.agents.map((a) => [a, a === "claude-code" && o.claudeBin ? fs.existsSync(o.claudeBin) : installed(ADAPTERS[a].bin)]));

  const rows: RunRow[] = [];
  let spent = 0;
  let stoppedForBudget = false;
  const shown = new Set<string>();
  const record = (row: RunRow) => {
    rows.push(row);
    fs.appendFileSync(files.jsonl, `${JSON.stringify(row)}\n`);
  };

  for (const [i, spec] of specs.entries()) {
    const adapter = ADAPTERS[spec.agent];
    const startedAt = new Date().toISOString();
    const base = { model: o.model ?? null, dryRun: o.dryRun, startedAt };
    const left = o.budgetUsd !== undefined ? o.budgetUsd - spent : undefined;
    if (left !== undefined && left <= 0.005) {
      stoppedForBudget = true;
      record({ runId: spec.id, agent: spec.agent, condition: spec.condition, ideaId: spec.idea.id, ...base, status: "skipped-budget", costUsd: null, toolCalls: 0, stackwiseCalls: 0 });
      continue;
    }
    const dir = path.join(scratch, spec.id);
    const project = path.join(dir, "project");
    const home = path.join(dir, "home");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    const ctx = {
      prompt: agentPrompt(spec.idea),
      condition: spec.condition,
      model: o.model,
      maxTurns: o.maxTurns,
      runBudgetUsd: left !== undefined ? Math.min(o.runCapUsd, left) : o.runCapUsd,
      pluginDir,
      serverPath,
      home,
    };
    const command = adapter.command(ctx);

    // Only Claude Code has a fake; a dry run of another agent shows the command it would run.
    const fake = o.dryRun && spec.agent === "claude-code";
    if ((o.dryRun && !fake) || !present.get(spec.agent)) {
      if (o.dryRun && !shown.has(`${spec.agent}.${spec.condition}`)) {
        shown.add(`${spec.agent}.${spec.condition}`);
        log(`${adapter.name}, ${spec.condition} StackWise, would run: ${[command.bin, ...command.args].map((a) => (a.length > 80 ? JSON.stringify(`${a.slice(0, 80)}...`) : a)).join(" ")}${command.files.length ? ` (and write ${command.files.map((f) => f.path).join(", ")})` : ""}`);
      }
      record({
        runId: spec.id,
        agent: spec.agent,
        condition: spec.condition,
        ideaId: spec.idea.id,
        ...base,
        status: "not-run",
        costUsd: null,
        toolCalls: 0,
        stackwiseCalls: 0,
        command: [command.bin, ...command.args.map((a) => (a.length > 160 ? `${a.slice(0, 160)}...` : a))],
        ...(o.dryRun ? {} : { error: `${adapter.name} isn't installed here (${adapter.bin} not on the PATH).` }),
      });
      continue;
    }

    for (const file of command.files) {
      fs.mkdirSync(path.dirname(path.join(project, file.path)), { recursive: true });
      fs.writeFileSync(path.join(project, file.path), file.content);
    }
    const claudeBin = spec.agent === "claude-code" ? o.claudeBin ?? process.env.STACKWISE_CLAUDE_BIN : undefined;
    const bin = claudeBin ?? command.bin;
    const started = Date.now();
    const result = await runAgent(bin, command.args, project, command.env, o.timeoutMs);
    const durationMs = Date.now() - started;
    const outcome: AgentOutcome = adapter.parse(result.lines, result.exitCode);
    if (!outcome.ok && !outcome.text && result.stderr.trim()) outcome.text = result.stderr.trim().slice(-300);
    spent = Math.round((spent + (outcome.costUsd ?? 0)) * 1e6) / 1e6;

    const problem = conditionProblem(spec.condition, outcome);
    const workspace = readWorkspace(project);
    const finished = outcome.ok && !result.timedOut;
    const score = finished && !problem ? scoreWorkspace(o.index, spec.idea, workspace) : undefined;
    const row = { ...rowFrom(spec, base, outcome, durationMs, score, problem, result.timedOut), stackFile: workspace.stackFile?.slice(0, 4000) ?? null };
    record(row);
    log(
      `[${i + 1}/${specs.length}] ${spec.id}: ${row.status}${score ? `, ${score.broken.length} broken, ${score.unknown} unknown, checks ${score.checksPassed ? "passed" : "failed"}` : row.error ? `, ${row.error}` : ""}, ${outcome.costUsd === null ? "cost not reported" : `$${outcome.costUsd.toFixed(4)}`}, ${(durationMs / 1000).toFixed(1)} s`,
    );
    if (!o.keep) fs.rmSync(dir, { recursive: true, force: true });
  }
  if (!o.keep) fs.rmSync(scratch, { recursive: true, force: true });
  else log(`Run folders kept in ${scratch}`);

  const meta = { date: o.date, dryRun: o.dryRun, model: o.model ?? null, ideas: new Set(specs.map((s) => s.idea.id)).size, agents: o.agents, budgetUsd: o.budgetUsd, spentUsd: spent, stoppedForBudget };
  fs.writeFileSync(files.summary, summaryMarkdown(meta, rows));
  fs.writeFileSync(files.handCheck, handCheckMarkdown(o.date, handCheckSample(rows, o.handCheckSize), new Map(ideas.map((i) => [i.id, i]))));
  return { rows, files, spentUsd: spent, stoppedForBudget };
}
