import { describe, expect, it } from "vitest";
import { fixtureIndex, fixtureOptions } from "@/engine/test-fixtures";
import type { Option } from "@/engine/schema";
import { decideHook, hookOutput } from "./hook";

const options: Option[] = fixtureOptions.map((o) => (o.id === "db-file" ? { ...o, setup: [...o.setup, { step: "npm install filedb", env: [], source: "https://example.com/install" }] } : o));
const index = fixtureIndex({ options });

const planFile = JSON.stringify({
  stackwise: 1,
  id: "fade1",
  version: 1,
  updatedAt: "2026-12-09T00:00:00.000Z",
  plan: { v: 1, appName: "Fade", description: "", features: "", answers: { saves_data: "yes" }, size: "up_to_100", priority: "spend_zero", builderId: "claude-code", pinned: { hosting: "host-serverless" }, notes: {} },
});
const read = (file: string) => {
  if (file === "/code/fade/stackwise.plan.json") return planFile;
  throw new Error("ENOENT");
};

describe("the install hook", () => {
  it("denies an install the plan's rules block, in Claude Code's PreToolUse shape", () => {
    const decision = decideHook(index, { tool_name: "Bash", tool_input: { command: "pnpm add filedb" } }, "/code/fade", read);
    const out = JSON.parse(hookOutput(decision));
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("StackWise stopped this install.");
  });

  it("stays out of the way without a plan file, for other tools, and for commands that install nothing", () => {
    expect(decideHook(index, { tool_name: "Bash", tool_input: { command: "pnpm add filedb" } }, "/code/other", read)).toBeNull();
    expect(decideHook(index, { tool_name: "Edit", tool_input: {} }, "/code/fade", read)).toBeNull();
    expect(decideHook(index, { tool_name: "Bash", tool_input: { command: "pnpm test" } }, "/code/fade", read)).toBeNull();
    expect(hookOutput(null)).toBe("");
  });

  it("falls back to the hook's cwd when Claude Code doesn't pass the project folder", () => {
    const decision = decideHook(index, { tool_name: "Bash", tool_input: { command: "npm i filedb" }, cwd: "/code/fade" }, undefined, read);
    expect(decision?.decision).toBe("deny");
  });
});
