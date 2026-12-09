import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Runs the committed plugin bundle the way Claude Code does: `node stackwise.mjs` from an empty
 * project folder, with no StackWise checkout around it. `pnpm build:plugin --check` (in CI) makes
 * sure the file matches the source.
 */

const bundle = path.join(__dirname, "..", "..", "plugin", "server", "stackwise.mjs");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-standalone-"));
const project = path.join(temp, "project");
const home = path.join(temp, "home");
fs.mkdirSync(project);
const env = { NODE_ENV: "test" as const, PATH: process.env.PATH ?? "", HOME: temp, STACKWISE_HOME: home, CLAUDE_PROJECT_DIR: project };

afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

describe("the plugin bundle", () => {
  it("serves StackWise's tools over stdio from outside the repo, with the catalog inside it", async () => {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bundle], cwd: project, env, stderr: "ignore" }));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["check_stack", "recommend_stack", "update_plan", "export_project", "wait_for_message"]));
      const result = await client.callTool({ name: "check_stack", arguments: { stack: { framework: "nextjs", hosting: "vercel", database: "supabase-db" } } });
      const data = JSON.parse((result.content as { text: string }[])[0].text);
      expect(data.verdict).toBeDefined();
      expect(data.stack.map((p: { option: string }) => p.option)).toEqual(expect.arrayContaining(["Next.js", "Vercel"]));
    } finally {
      await client.close();
    }
  }, 30_000);

  it("starts a plan for an empty project folder, writes stackwise.plan.json, and won't start a second", async () => {
    const dir = path.join(temp, "fresh");
    fs.mkdirSync(dir);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bundle], cwd: dir, env: { ...env, CLAUDE_PROJECT_DIR: dir }, stderr: "ignore" }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0].text;
      return { error: Boolean(result.isError), text };
    };
    try {
      const started = await call("start_plan", { app_name: "Fade", description: "Bookings for a barber shop.", answers: { saves_data: "yes", login: "yes" }, parts: { database: "supabase-db" }, note: "First plan from the plugin." });
      expect(started.error).toBe(false);
      const file = JSON.parse(fs.readFileSync(path.join(dir, "stackwise.plan.json"), "utf8"));
      expect(file).toMatchObject({ stackwise: 1, plan: { appName: "Fade", pinned: { database: "supabase-db" } } });
      expect(fs.existsSync(path.join(home, "plans", `${file.id}.json`))).toBe(true);
      expect((await call("get_plan", {})).text).toContain("Fade");
      const again = await call("start_plan", { app_name: "Fade", description: "Again.", note: "Second try." });
      expect(again).toMatchObject({ error: true });
      expect(again.text).toContain("already has a stackwise.plan.json");
    } finally {
      await client.close();
    }
  }, 30_000);

  it("runs as the install hook: quiet without a plan file", () => {
    const input = JSON.stringify({ tool_name: "Bash", tool_input: { command: "pnpm add stripe" }, cwd: project });
    const run = spawnSync(process.execPath, [bundle, "guard"], { input, env, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("");
  });

  it("runs as the install hook: stops a package that would swap a service the plan picked", () => {
    const dir = path.join(temp, "planned");
    fs.mkdirSync(dir);
    const plan = { v: 1, appName: "Fade", description: "", features: "", answers: { saves_data: "yes", login: "yes", sends_email: "yes" }, size: "up_to_100", priority: "spend_zero", builderId: "claude-code", pinned: { email: "resend" }, notes: {} };
    fs.writeFileSync(path.join(dir, "stackwise.plan.json"), JSON.stringify({ stackwise: 1, id: "fade1", version: 1, updatedAt: "2026-12-09T00:00:00.000Z", plan }));
    const hook = (command: string) => spawnSync(process.execPath, [bundle, "guard"], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), env: { ...env, CLAUDE_PROJECT_DIR: dir }, encoding: "utf8" });

    const swap = hook("npm install postmark");
    expect(swap.status).toBe(0);
    const out = JSON.parse(swap.stdout).hookSpecificOutput;
    expect(out.permissionDecision).toBe("deny");
    expect(out.permissionDecisionReason).toContain("would replace Resend");
    expect(hook("npm install resend").stdout).toBe("");
    expect(hook("npm install left-pad").stdout).toBe("");
  });
});
