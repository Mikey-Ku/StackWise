import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Option, SlotId } from "@/engine/schema";
import { fixtureIndex, fixtureOptions } from "@/engine/test-fixtures";
import {
  aggregate,
  agentPrompt,
  claudeCode,
  codex,
  conditionProblem,
  copilot,
  gemini,
  handCheckMarkdown,
  handCheckSample,
  ideaProblems,
  ideasSchema,
  mapService,
  paired,
  runMatrix,
  scoreWorkspace,
  summaryMarkdown,
  wilson,
  type AgentContext,
  type Idea,
  type RunRow,
  type Score,
} from "./eval-agents-core";
import { refusal, runEval, type EvalOptions } from "./eval-agents-run";

// Structural ideas for the harness only. The real ideas live in evals/agents/ideas.json.
const idea = (id: string, answers: Idea["answers"] = { saves_data: "yes" }, reviewed = false): Idea => ({ id, description: `App ${id} that saves things.`, answers, reviewed });
const EM_DASH = "\u2014";

describe("the ideas file", () => {
  const ideas = ideasSchema.parse(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "evals", "agents", "ideas.json"), "utf8")));

  it("has 50 drafted ideas, none reviewed yet, answering only real questions", () => {
    expect(ideas).toHaveLength(50);
    expect(ideas.every((i) => !i.reviewed)).toBe(true);
    expect(ideaProblems(fixtureIndex(), ideas)).toEqual([]);
    expect(JSON.stringify(ideas)).not.toContain(EM_DASH);
  });

  it("catches duplicate ids and unknown questions", () => {
    expect(ideaProblems(fixtureIndex(), [idea("a"), idea("a", { nope: "yes" })])).toEqual(['Two ideas have the id "a".', 'Idea a answers an unknown question "nope".']);
  });
});

describe("the matrix and the task", () => {
  it("runs every idea without and with StackWise per agent, alternating which goes first", () => {
    const specs = runMatrix([idea("a"), idea("b"), idea("c")], ["claude-code", "codex"], 2);
    expect(specs.map((s) => s.id)).toEqual([
      "claude-code.without.a",
      "claude-code.with.a",
      "codex.without.a",
      "codex.with.a",
      "claude-code.with.b",
      "claude-code.without.b",
      "codex.with.b",
      "codex.without.b",
    ]);
  });

  it("gives both conditions the same words, with the part names and the file shape", () => {
    const prompt = agentPrompt(idea("a"));
    expect(prompt).toContain('"App a that saves things."');
    expect(prompt).toContain('{"parts": {"framework"');
    expect(prompt).toContain("framework, hosting, domain, database, login");
    expect(prompt).not.toMatch(/stackwise/i);
    expect(prompt).not.toContain(EM_DASH);
  });
});

describe("mapping product names to options", () => {
  const index = fixtureIndex();

  it("matches exact names, drops parentheses, and refuses to guess between options", () => {
    expect(mapService(index, "database", "db-file")).toMatchObject({ option: "db-file", how: "exact" });
    expect(mapService(index, "database", "DB File (local)")).toMatchObject({ option: "db-file", how: "exact" });
    expect(mapService(index, "database", "Postgres (db-hosted)")).toMatchObject({ option: "db-hosted", how: "exact" });
    expect(mapService(index, "hosting", "host-server pro")).toMatchObject({ option: "host-server", how: "prefix" });
    expect(mapService(index, "login", "login")).toMatchObject({ how: "ambiguous", candidates: ["login-acme", "login-cheap", "login-lib", "login-solo"] });
    expect(mapService(index, "database", "Something Else")).toEqual({ part: "database", value: "Something Else", how: "none" });
    // A name is only read in its own part.
    expect(mapService(index, "login", "db-file").how).toBe("none");
  });
});

describe("scoring a finished folder", () => {
  const withSdk = (option: Option, pkg: string): Option => ({ ...option, setup: [{ step: `Run npm install ${pkg} in the project.`, env: [], source: "https://example.com/setup" }] });
  const index = fixtureIndex({
    options: fixtureOptions.map((o) => (o.id === "db-hosted" ? withSdk(o, "dbhosted-sdk") : o.id === "pay-card" ? withSdk(o, "paycard") : o)),
  });
  const files = (parts: Record<string, string> | null, deps: string[] = [], installed = deps) => ({
    stackFile: parts ? JSON.stringify({ parts }) : null,
    packageJson: JSON.stringify({ dependencies: Object.fromEntries(deps.map((d) => [d, "1.0.0"])) }),
    installed: new Set(installed),
  });

  it("finds a broken pairing with StackWise's own rules", () => {
    const score = scoreWorkspace(index, idea("a"), files({ framework: "fw-server", hosting: "host-serverless", database: "db-file" }));
    expect(score.selection).toEqual({ framework: "fw-server", hosting: "host-serverless", database: "db-file" });
    expect(score.broken.map((b) => b.ruleId)).toEqual(["file-database-needs-disk"]);
    expect(score.checksPassed).toBe(true);
  });

  it("counts a service it doesn't know as unknown, never as working, and a needed part left out as missing", () => {
    const score = scoreWorkspace(index, idea("a", { saves_data: "yes", login: "yes" }), files({ framework: "fw-server", hosting: "host-serverless", database: "db-hosted", login: "MadeUpAuth" }));
    expect(score.selection.login).toBe("own-login");
    expect(score.unrecognized).toBe(1);
    expect(score.unknown).toBeGreaterThanOrEqual(1);
    expect(score.broken).toEqual([]);

    const missing = scoreWorkspace(index, idea("a", { saves_data: "yes", login: "yes" }), files({ framework: "fw-server", hosting: "host-serverless", database: "db-hosted" }));
    expect(missing.missing).toEqual(["login"]);

    // An unknown framework has no stand-in option, so it can't silently pass either.
    const framework = scoreWorkspace(index, idea("a"), files({ framework: "Mystery.js", hosting: "host-serverless", database: "db-hosted" }));
    expect(framework.selection.framework).toBeUndefined();
    expect(framework.unknown).toBeGreaterThanOrEqual(1);
  });

  it("fills a part from package.json and checks the installs agree with the stack", () => {
    const filled = scoreWorkspace(index, idea("a"), files({ framework: "fw-server", hosting: "host-server" }, ["dbhosted-sdk"]));
    expect(filled.fromPackages).toEqual([{ slot: "database", option: "db-hosted", package: "dbhosted-sdk" }]);
    expect(filled.selection.database).toBe("db-hosted");

    const disagree = scoreWorkspace(index, idea("a"), files({ framework: "fw-server", hosting: "host-server", database: "db-file", payments: "pay-card" }, ["dbhosted-sdk"]));
    const check = disagree.checks.find((c) => c.name === "installs match the stack")!;
    expect(check.ok).toBe(false);
    expect(check.detail).toContain("installed but not in the stack: dbhosted-sdk");
    expect(check.detail).toContain("none of its packages installed: pay-card");

    const notInstalled = scoreWorkspace(index, idea("a"), files({ framework: "fw-server", hosting: "host-server", database: "db-hosted" }, ["dbhosted-sdk"], []));
    expect(notInstalled.checks.find((c) => c.name === "packages installed")).toMatchObject({ ok: false });
  });

  it("fails the checks when the files are missing or malformed", () => {
    const none = scoreWorkspace(index, idea("a"), { stackFile: null, packageJson: null, installed: new Set() });
    expect(none.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["stack file", "framework and host named", "package.json"]);
    const bad = scoreWorkspace(index, idea("a"), { stackFile: '{"framework":"x"}', packageJson: "{", installed: new Set() });
    expect(bad.checks[0].detail).toContain('{"parts"');
    expect(bad.checksPassed).toBe(false);
  });
});

describe("agent adapters", () => {
  const ctx = (condition: "with" | "without"): AgentContext => ({ prompt: "do it", condition, model: "haiku", maxTurns: 30, runBudgetUsd: 0.5, pluginDir: "/sw/plugin", serverPath: "/sw/plugin/server/stackwise.mjs", home: "/tmp/home" });

  it("runs Claude Code through the loop runner's flags, isolated from this computer's setup", () => {
    const without = claudeCode.command(ctx("without"));
    const withSw = claudeCode.command(ctx("with"));
    expect(without.args.slice(0, 2)).toEqual(["-p", "do it"]);
    expect(without.args).toEqual(expect.arrayContaining(["--output-format", "stream-json", "--max-turns", "30", "--model", "haiku", "--max-budget-usd", "0.50", "--permission-mode", "acceptEdits", "--setting-sources", "project", "--no-session-persistence"]));
    expect(without.args).not.toContain("--plugin-dir");
    expect(withSw.args).toEqual(expect.arrayContaining(["--plugin-dir", "/sw/plugin"]));
    // The isolation flags come before --allowedTools, whose list would swallow them.
    expect(without.args.indexOf("--setting-sources")).toBeLessThan(without.args.indexOf("--allowedTools"));
    expect(without.env).toEqual({ ENABLE_CLAUDEAI_MCP_SERVERS: "false", STACKWISE_HOME: "/tmp/home" });
  });

  it("reads Claude Code's stream-json: tools loaded, tool calls, cost, turns and tokens", () => {
    const lines = [
      JSON.stringify({ type: "system", subtype: "init", tools: ["Bash", "mcp__plugin_stackwise_stackwise__check_stack"] }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__plugin_stackwise_stackwise__check_stack", input: {} }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm i stripe" } }] } }),
      JSON.stringify({ type: "result", subtype: "success", num_turns: 7, total_cost_usd: 0.012, result: "done", usage: { input_tokens: 10, output_tokens: 900, cache_read_input_tokens: 200000, cache_creation_input_tokens: 36000 } }),
    ];
    expect(claudeCode.parse(lines, 0)).toEqual({ ok: true, turns: 7, costUsd: 0.012, text: "done", tokens: { input: 10, output: 900, cacheRead: 200000, cacheWrite: 36000 }, toolCalls: ["mcp__plugin_stackwise_stackwise__check_stack", "Bash"], stackwiseLoaded: true });
    expect(claudeCode.parse(["not json"], 1)).toMatchObject({ ok: false, costUsd: null, stackwiseLoaded: null });
  });

  it("gives the unverified agents StackWise only in the with condition", () => {
    expect(codex.command(ctx("without")).args.join(" ")).not.toContain("mcp_servers.stackwise");
    expect(codex.command(ctx("with")).args.join(" ")).toContain(`mcp_servers.stackwise.args=["/sw/plugin/server/stackwise.mjs"]`);
    expect(gemini.command(ctx("without")).files).toEqual([]);
    expect(gemini.command(ctx("with")).files[0].path).toBe(".gemini/settings.json");
    expect(gemini.command(ctx("with")).args).toEqual(expect.arrayContaining(["--allowed-mcp-server-names", "stackwise"]));
    expect(copilot.command(ctx("without")).args).not.toContain("--additional-mcp-config");
    expect(JSON.parse(copilot.command(ctx("with")).args.at(-1)!).mcpServers.stackwise.args).toEqual(["/sw/plugin/server/stackwise.mjs"]);
    for (const adapter of [codex, gemini, copilot]) expect(adapter.verified).toBe(false);
  });

  it("parses the other agents' JSON Lines defensively, and never invents a cost", () => {
    const codexLines = [
      JSON.stringify({ type: "thread.started" }),
      JSON.stringify({ type: "item.completed", item: { type: "mcp_tool_call", server: "stackwise", tool: "check_stack" } }),
      JSON.stringify({ type: "item.completed", item: { type: "command_execution" } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5 } }),
    ];
    expect(codex.parse(codexLines, 0)).toMatchObject({ ok: true, turns: 1, costUsd: null, tokens: { input: 100, output: 25, cacheRead: 40 }, toolCalls: ["mcp:stackwise:check_stack", "command"] });
    expect(codex.parse([...codexLines, JSON.stringify({ type: "turn.failed" })], 0).ok).toBe(false);
    expect(gemini.parse([JSON.stringify({ type: "tool_use", tool_name: "mcp_stackwise_check_stack" }), JSON.stringify({ type: "result", response: "ok", stats: {} })], 0)).toMatchObject({ ok: true, costUsd: null, toolCalls: ["mcp_stackwise_check_stack"] });
    expect(gemini.parse([JSON.stringify({ type: "result" })], 53).ok).toBe(false);
    expect(copilot.parse([JSON.stringify({ data: { toolName: "stackwise-check_stack" } })], 0)).toMatchObject({ ok: true, costUsd: null, toolCalls: ["stackwise-check_stack"] });
  });

  it("marks a run invalid when its tools don't match its condition", () => {
    const outcome = (stackwiseLoaded: boolean | null, toolCalls: string[] = []) => ({ ok: true, costUsd: 0, toolCalls, stackwiseLoaded });
    expect(conditionProblem("without", outcome(false))).toBeNull();
    expect(conditionProblem("without", outcome(true))).toContain("without StackWise");
    expect(conditionProblem("without", outcome(null, ["mcp:stackwise:check_stack"]))).toContain("without StackWise");
    expect(conditionProblem("with", outcome(false))).toContain("weren't loaded");
    expect(conditionProblem("with", outcome(null))).toBeNull();
  });
});

describe("adding runs up", () => {
  const score = (broken: number, checksPassed = true): Score => ({
    selection: {},
    parts: [{ part: "database", value: "x", option: "db-file", how: "exact" }],
    fromPackages: [],
    unknownParts: [],
    dependencies: [],
    broken: Array.from({ length: broken }, () => ({ ruleId: "file-database-needs-disk", title: "Your data would disappear", slots: ["hosting", "database"] as SlotId[] })),
    warnings: [],
    unknown: 1,
    unrecognized: 0,
    missing: [],
    checks: [{ name: "stack file", ok: checksPassed }],
    checksPassed,
  });
  const row = (condition: "with" | "without", ideaId: string, broken: number, extra: Partial<RunRow> = {}): RunRow => ({
    runId: `claude-code.${condition}.${ideaId}`,
    agent: "claude-code",
    condition,
    ideaId,
    model: "haiku",
    dryRun: false,
    status: "scored",
    startedAt: "2026-12-11T00:00:00.000Z",
    durationMs: 60000,
    turns: 10,
    costUsd: 0.02,
    toolCalls: 5,
    stackwiseCalls: condition === "with" ? 2 : 0,
    score: score(broken),
    ...extra,
  });
  const rows = [row("without", "a", 1), row("with", "a", 0), row("without", "b", 0), row("with", "b", 0), row("without", "c", 0, { status: "agent-error", score: undefined, costUsd: 0.01 }), row("with", "c", 0, { status: "skipped-budget", score: undefined, costUsd: null })];

  it("gives a 95% Wilson interval with every rate", () => {
    const ci = wilson(8, 50)!;
    expect(ci.low).toBeCloseTo(0.0834, 3);
    expect(ci.high).toBeCloseTo(0.2852, 3);
    expect(wilson(0, 0)).toBeNull();
  });

  it("counts broken pairings, checks, cost, StackWise use and errors per agent and condition", () => {
    const [without, withSw] = aggregate(rows);
    expect(without).toMatchObject({ condition: "without", runs: 3, scored: 2, broken: 1, brokenPairings: 1, checksPassed: 2, usedStackwise: 0, costed: 3, errors: 1, skipped: 0 });
    expect(without.costTotal).toBeCloseTo(0.05);
    expect(withSw).toMatchObject({ condition: "with", runs: 3, scored: 2, broken: 0, usedStackwise: 2, costed: 2, skipped: 1 });
    expect(paired(rows)).toEqual([{ agent: "claude-code", pairs: 2, fewer: 1, same: 1, more: 0 }]);
  });

  it("writes a summary that shows sample sizes and says what the judge is", () => {
    const text = summaryMarkdown({ date: "2026-12-11", dryRun: false, model: "haiku", ideas: 3, agents: ["claude-code", "codex"], budgetUsd: 1, spentUsd: 0.09, stoppedForBudget: true }, rows);
    expect(text).toContain("| Claude Code, without StackWise | 2 of 3 | 1/2 (50%, 9 to 91%)");
    expect(text).toContain("The run stopped at the budget");
    expect(text).toContain("The judge is StackWise's own rules");
    expect(text).toContain("Unverified adapters");
    expect(text).not.toContain(EM_DASH);
  });

  it("samples the same runs for the hand check every time", () => {
    const sample = handCheckSample(rows, 3);
    expect(sample.map((r) => r.runId)).toEqual(handCheckSample(rows, 3).map((r) => r.runId));
    expect(sample.every((r) => r.status === "scored")).toBe(true);
    // Only scored runs are sampled, and never more than there are.
    expect(handCheckSample(rows, 10, "other")).toHaveLength(4);
    const text = handCheckMarkdown("2026-12-11", sample, new Map([["a", idea("a")]]));
    expect(text).toContain("- [ ] Each broken verdict holds when I read its sources");
    expect(text).not.toContain(EM_DASH);
  });
});

describe("the harness, end to end with the fake agent", () => {
  let out: string;
  const fake = path.join(__dirname, "eval-agents-fake.mjs");
  const options = (over: Partial<EvalOptions> = {}): EvalOptions => ({
    root: path.join(__dirname, ".."),
    index: fixtureIndex(),
    ideas: [idea("one", { saves_data: "yes", login: "yes" }), idea("two")],
    agents: ["claude-code"],
    runCapUsd: 0.5,
    maxTurns: 30,
    dryRun: true,
    includeUnreviewed: false,
    allowUnmetered: false,
    keep: false,
    timeoutMs: 60_000,
    outDir: out,
    date: "2026-12-11",
    handCheckSize: 2,
    claudeBin: fake,
    log: () => {},
    ...over,
  });

  beforeEach(() => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), "sw-agent-eval-test-"));
  });
  afterEach(() => {
    delete process.env.FAKE_AGENT_COST;
    fs.rmSync(out, { recursive: true, force: true });
  });

  it("refuses a real run without a budget, on unreviewed ideas, or with agents it can't meter", () => {
    const base = { dryRun: false, budgetUsd: 1, includeUnreviewed: false, allowUnmetered: false, agents: ["claude-code" as const], ideas: [idea("a", {}, true)], index: fixtureIndex() };
    expect(refusal({ ...base, dryRun: true, budgetUsd: undefined })).toBeNull();
    expect(refusal({ ...base, budgetUsd: undefined })).toContain("--budget-usd");
    expect(refusal({ ...base, ideas: [idea("a")] })).toContain("No idea is reviewed");
    expect(refusal({ ...base, agents: ["claude-code", "gemini"] })).toContain("--allow-unmetered");
    expect(refusal(base)).toBeNull();
  });

  it("runs each idea in its own folder, scores it, and writes the results, summary and hand check", async () => {
    const result = await runEval(options({ agents: ["claude-code", "codex"] }));
    expect(result.rows.map((r) => `${r.runId}:${r.status}`)).toEqual([
      "claude-code.without.one:scored",
      "claude-code.with.one:scored",
      "codex.without.one:not-run",
      "codex.with.one:not-run",
      "claude-code.with.two:scored",
      "claude-code.without.two:scored",
      "codex.with.two:not-run",
      "codex.without.two:not-run",
    ]);
    const claude = result.rows.filter((r) => r.agent === "claude-code");
    expect(claude.filter((r) => r.condition === "with").every((r) => r.stackwiseCalls === 1)).toBe(true);
    expect(claude.filter((r) => r.condition === "without").every((r) => r.stackwiseCalls === 0)).toBe(true);
    expect(claude.every((r) => r.costUsd === 0 && r.stackFile?.includes('"parts"'))).toBe(true);
    // The fake names real products, which the fixture catalog doesn't know: unknown, never "works".
    expect(claude.every((r) => r.score!.unknown > 0)).toBe(true);
    expect(result.rows.find((r) => r.runId === "codex.with.one")!.command!.slice(0, 2)).toEqual(["codex", "exec"]);
    expect(path.basename(result.files.jsonl)).toBe("2026-12-11.dry-run.jsonl");
    expect(fs.readFileSync(result.files.jsonl, "utf8").trim().split("\n")).toHaveLength(8);
    expect(fs.readFileSync(result.files.summary, "utf8")).toContain("(dry run)");
    expect(fs.readFileSync(result.files.handCheck, "utf8")).toContain("## 2.");
    // A second run the same day gets its own files.
    expect(path.basename((await runEval(options())).files.jsonl)).toBe("2026-12-11.dry-run-2.jsonl");
  });

  it("stops at the budget and skips the rest", async () => {
    process.env.FAKE_AGENT_COST = "0.03";
    const result = await runEval(options({ budgetUsd: 0.05 }));
    expect(result.rows.map((r) => r.status)).toEqual(["scored", "scored", "skipped-budget", "skipped-budget"]);
    expect(result.spentUsd).toBeCloseTo(0.06);
    expect(result.stoppedForBudget).toBe(true);
  });
});
