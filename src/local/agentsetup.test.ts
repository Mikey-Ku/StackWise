import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { parse as parseToml } from "smol-toml";
import { afterAll, describe, expect, it } from "vitest";
import { doneCommand } from "./donecheck";

/**
 * `stackwise setup --vscode --cursor --roo --codex` and `stackwise done`, run through bin/stackwise
 * the way a person runs them, into a temporary project. Then each written MCP config is started
 * exactly as it says (command, args, cwd, env, with `${workspaceFolder}` filled in the way VS Code
 * and Cursor fill it) and its tools are listed with the MCP SDK's client. Codex's hooks are run
 * with Codex's hook input. Nothing touches the real home folder: HOME and STACKWISE_HOME are temp.
 * What this can't show is the editors themselves loading the files: docs/AGENTS.md says which runs
 * are still to do.
 */

const repo = path.join(__dirname, "..", "..");
const cli = path.join(repo, "bin", "stackwise");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-agents-"));
const project = path.join(temp, "fade");
const home = path.join(temp, "home");
fs.mkdirSync(project);
const baseEnv = { PATH: process.env.PATH ?? "", HOME: home, STACKWISE_HOME: path.join(home, ".stackwise"), NODE_ENV: "test" as const };

const plan = { v: 1, appName: "Fade", description: "", features: "", answers: { saves_data: "yes", login: "yes", sends_email: "yes" }, size: "up_to_100", priority: "spend_zero", builderId: "cursor", pinned: { email: "resend" }, notes: {} };
fs.writeFileSync(path.join(project, "stackwise.plan.json"), JSON.stringify({ stackwise: 1, id: "fade1", version: 1, updatedAt: "2026-12-11T00:00:00.000Z", plan }));
fs.writeFileSync(path.join(project, "AGENTS.md"), "# Fade\n\nUse tabs.\n");

afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

const runCli = (...args: string[]) => spawnSync(cli, args, { cwd: temp, env: baseEnv, encoding: "utf8", timeout: 60_000 });
const read = (file: string) => fs.readFileSync(path.join(project, file), "utf8");
const fill = (value: string) => value.replaceAll("${workspaceFolder}", project);

interface Launch {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}

/** Starts a server the way its config says and returns its tool names and what get_plan says. */
async function start(launch: Launch) {
  const env = Object.fromEntries(Object.entries(launch.env ?? {}).map(([k, v]) => [k, fill(v)]));
  const client = new Client({ name: "agent-config-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: launch.command,
      args: (launch.args ?? []).map(fill),
      // No cwd in the config: the editor picks one. Start somewhere that isn't the project, so only the config can point there.
      cwd: launch.cwd ? fill(launch.cwd) : temp,
      env: { ...baseEnv, ...env },
      stderr: "ignore",
    }),
  );
  try {
    const { tools } = await client.listTools();
    const result = await client.callTool({ name: "get_plan", arguments: {} });
    return { tools: tools.map((t) => t.name), plan: (result.content as { text: string }[])[0].text };
  } finally {
    await client.close();
  }
}

const TOOLS = ["check_stack", "compare_options", "update_plan", "setup_steps", "get_playbook", "start_plan", "record_lesson", "get_plan"];

describe("stackwise setup for other agents", () => {
  it("writes every agent's MCP config and instructions, keeping the project's own AGENTS.md", () => {
    const run = runCli("setup", "--vscode", "--cursor", "--roo", "--codex", project);
    expect(run.status, run.stderr).toBe(0);
    for (const file of [".vscode/mcp.json", ".github/copilot-instructions.md", ".cursor/mcp.json", "AGENTS.md", ".roo/mcp.json", ".roo/rules/stackwise.md", ".codex/config.toml", ".codex/hooks.json"]) {
      expect(fs.existsSync(path.join(project, file)), file).toBe(true);
      expect(run.stdout).toContain(file);
    }
    expect(read("AGENTS.md").startsWith("# Fade\n\nUse tabs.\n")).toBe(true);
    expect(run.stdout).toContain("code --add-mcp");
    // Running it again changes nothing.
    const again = runCli("setup", "--vscode", "--cursor", "--roo", "--codex", project);
    expect(again.stdout.match(/unchanged/g)).toHaveLength(8);
  }, 60_000);

  it("refuses an unknown agent", () => {
    const run = runCli("setup", "--copilot", project);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Unknown option --copilot");
  }, 30_000);

  it("VS Code's .vscode/mcp.json starts StackWise with its tools, on this project", async () => {
    const launch = JSON.parse(read(".vscode/mcp.json")).servers.stackwise as Launch & { type: string };
    expect(launch.type).toBe("stdio");
    const server = await start(launch);
    expect(server.tools).toEqual(expect.arrayContaining(TOOLS));
    expect(server.plan).toContain("Fade");
  }, 30_000);

  it("Cursor's .cursor/mcp.json starts StackWise with its tools, on this project", async () => {
    const server = await start(JSON.parse(read(".cursor/mcp.json")).mcpServers.stackwise);
    expect(server.tools).toEqual(expect.arrayContaining(TOOLS));
    expect(server.plan).toContain("Fade");
  }, 30_000);

  it("Roo Code's .roo/mcp.json starts StackWise with its tools, on this project", async () => {
    const server = await start(JSON.parse(read(".roo/mcp.json")).mcpServers.stackwise);
    expect(server.tools).toEqual(expect.arrayContaining(TOOLS));
    expect(server.plan).toContain("Fade");
  }, 30_000);

  it("Codex's .codex/config.toml starts StackWise with its tools, on this project", async () => {
    const config = parseToml(read(".codex/config.toml")) as unknown as { mcp_servers: Record<string, Launch> };
    const server = await start(config.mcp_servers.stackwise);
    expect(server.tools).toEqual(expect.arrayContaining(TOOLS));
    expect(server.plan).toContain("Fade");
  }, 30_000);

  it("Codex's hooks stop an install that swaps the plan's pick, and send Codex back while a check fails", () => {
    const hooks = JSON.parse(read(".codex/hooks.json")).hooks as Record<string, { hooks: { command: string }[] }[]>;
    // Codex's hook input: Claude Code's fields plus its own, and no CLAUDE_PROJECT_DIR in the environment.
    const hook = (event: string, input: Record<string, unknown>) =>
      spawnSync("sh", ["-c", hooks[event][0].hooks[0].command], { cwd: project, env: baseEnv, encoding: "utf8", input: JSON.stringify({ session_id: "codex-1", turn_id: "t1", model: "gpt-5", hook_event_name: event, cwd: project, ...input }) });

    const swap = hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm install postmark" } });
    expect(swap.status).toBe(0);
    expect(JSON.parse(swap.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    const fine = hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" } });
    expect(fine.stdout).toBe("");

    expect(JSON.parse(hook("SessionStart", { source: "startup" }).stdout).hookSpecificOutput.additionalContext).toContain("Fade");

    fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { test: "echo broken-test && exit 1" } }));
    const stop = hook("Stop", { stop_hook_active: false, last_assistant_message: "Done." });
    expect(stop.status).toBe(0);
    const out = JSON.parse(stop.stdout);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("broken-test");
  }, 60_000);
});

describe("stackwise done", () => {
  it("exits non-zero with the failing check's output, then zero once it passes", () => {
    const dir = path.join(temp, "done");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { typecheck: "echo types-ok", test: "echo assertion-failed && exit 1" } }));
    const failing = runCli("done", dir);
    expect(failing.status).toBe(1);
    expect(failing.stdout).toContain("passed  npm run typecheck");
    expect(failing.stdout).toContain("FAILED  npm run test");
    expect(failing.stdout).toContain("assertion-failed");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "echo fine" } }));
    const passing = runCli("done", dir);
    expect(passing.status).toBe(0);
    expect(passing.stdout).toContain("done check passed");
  }, 60_000);

  it("says so when there's nothing to run, and lists what a failure kept from running", () => {
    expect(doneCommand(temp, {})).toEqual({ code: 0, lines: [expect.stringContaining("No checks to run")] });
    const run = (command: string) => ({ status: command.includes("typecheck") ? 1 : 0, output: "line\nlast" });
    const result = doneCommand(temp, { STACKWISE_DONE_CHECKS: JSON.stringify(["pnpm typecheck", "pnpm test"]) }, run);
    expect(result.code).toBe(1);
    expect(result.lines).toEqual(expect.arrayContaining(["FAILED  pnpm typecheck", expect.stringContaining("not run  pnpm test"), "line\nlast"]));
  });

  it("adds the visual check for a web app and names it in plain words", () => {
    const web = fs.mkdtempSync(path.join(os.tmpdir(), "sw-done-web-"));
    fs.writeFileSync(path.join(web, "package.json"), JSON.stringify({ scripts: { dev: "next dev", test: "vitest" }, dependencies: { next: "16.0.0" } }));
    const seen: string[] = [];
    const run = (command: string) => (seen.push(command), { status: command.includes("visual") ? 1 : 0, output: "/wrapped: HTTP 500" });
    const result = doneCommand(web, {}, run, '"node" "/plugin/stackwise.mjs" visual');
    expect(seen.at(-1)).toContain("visual");
    expect(result.code).toBe(1);
    expect(result.lines).toEqual(expect.arrayContaining(["FAILED  the visual check", expect.stringContaining("the visual check failed")]));
    fs.rmSync(web, { recursive: true, force: true });
  });
});
