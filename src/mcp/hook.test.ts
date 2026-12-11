import { describe, expect, it } from "vitest";
import { fixtureIndex, fixtureOptions } from "@/engine/test-fixtures";
import type { Option } from "@/engine/schema";
import { MAX_RETURNS, sessionChanged, type SessionState } from "./done";
import { decideDone, decideEdit, decideHook, hookOutput, startOutput } from "./hook";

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

describe("live deploys", () => {
  it("holds a production deploy for the person in a StackWise project", () => {
    const decision = decideHook(index, { tool_name: "Bash", tool_input: { command: "pnpm build && npx vercel --prod" } }, "/code/fade", read);
    const out = JSON.parse(hookOutput(decision));
    expect(out.hookSpecificOutput.permissionDecision).toBe("ask");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("production deploy on Vercel");
  });

  it("lets a preview deploy through, and says nothing outside a StackWise project", () => {
    expect(decideHook(index, { tool_name: "Bash", tool_input: { command: "vercel deploy" } }, "/code/fade", read)).toBeNull();
    expect(decideHook(index, { tool_name: "Bash", tool_input: { command: "vercel --prod" } }, "/code/other", read)).toBeNull();
  });
});

describe("package.json edited by hand", () => {
  const withPackage = (deps: Record<string, string>) => (file: string) => (file === "/code/fade/package.json" ? JSON.stringify({ dependencies: deps }) : read(file));

  it("blocks after an edit that adds a package the rules block, and says to take it out", () => {
    const out = decideEdit(index, { tool_name: "Edit", tool_input: { file_path: "/code/fade/package.json" } }, "/code/fade", withPackage({ filedb: "^1.0.0", react: "^19" }));
    const parsed = JSON.parse(out);
    expect(parsed.decision).toBe("block");
    expect(parsed.reason).toContain("take the package back out of package.json");
  });

  it("is quiet for other files and for packages that fit", () => {
    expect(decideEdit(index, { tool_name: "Edit", tool_input: { file_path: "/code/fade/src/app.ts" } }, "/code/fade", withPackage({ filedb: "1" }))).toBe("");
    expect(decideEdit(index, { tool_name: "Write", tool_input: { file_path: "/code/fade/package.json" } }, "/code/fade", withPackage({ react: "^19" }))).toBe("");
  });
});

describe("session start", () => {
  it("gives Claude the plan's stack and how the guards work", () => {
    const starts: string[] = [];
    const out = JSON.parse(startOutput(index, "/code/fade", read, "s9", (_dir, session) => starts.push(session), null));
    expect(starts).toEqual(["s9"]);
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.additionalContext).toContain("StackWise plan for Fade");
    expect(out.hookSpecificOutput.additionalContext).toContain("check_stack");
    expect(startOutput(index, "/code/other", read, undefined, undefined, null)).toBe("");
  });
});

describe("the done check", () => {
  const pkg = JSON.stringify({ scripts: { test: "vitest run", lint: "eslint .", dev: "next dev" } });
  const files = (file: string) => (file === "/code/fade/package.json" ? pkg : read(file));
  const base = { memoryHome: null, read: files, changed: () => true, env: {}, state: (_d: string, session: string) => ({ session, returns: 0 }), save: () => {} };

  it("runs lint then test with the project's package manager, and lets Claude stop when they pass", () => {
    const ran: string[] = [];
    const result = decideDone({ session_id: "s1" }, "/code/fade", { ...base, run: (c) => (ran.push(c), { status: 0, output: "" }) });
    expect(ran).toEqual(["npm run lint", "npm run test"]);
    expect(result.output).toBe("");
  });

  it("sends Claude back with the failing check's output, and stops sending it back after three returns", () => {
    const run = (c: string) => (c.endsWith("test") ? { status: 1, output: "FAIL src/a.test.ts\nexpected 2, got 3" } : { status: 0, output: "" });
    const saved: number[] = [];
    const first = JSON.parse(decideDone({ session_id: "s1" }, "/code/fade", { ...base, run, save: (_d, state) => saved.push(state.returns) }).output);
    expect(first.decision).toBe("block");
    expect(first.reason).toContain("`npm run test` failed");
    expect(first.reason).toContain("expected 2, got 3");
    expect(saved).toEqual([1]);
    const last = JSON.parse(decideDone({ session_id: "s1" }, "/code/fade", { ...base, run, state: (_d: string, session: string) => ({ session, returns: MAX_RETURNS }) }).output);
    expect(last.decision).toBeUndefined();
    expect(last.systemMessage).toContain("still fails");
  });

  it("runs the loop's own checks when the runner sets them, and nothing when turned off, unchanged or outside a plan", () => {
    const ran: string[] = [];
    decideDone({}, "/code/fade", { ...base, env: { STACKWISE_DONE_CHECKS: '["pnpm test -- auth"]' }, run: (c) => (ran.push(c), { status: 0, output: "" }) });
    expect(ran).toEqual(["pnpm test -- auth"]);
    const never = () => {
      throw new Error("should not run");
    };
    expect(decideDone({}, "/code/fade", { ...base, env: { STACKWISE_DONE_CHECK: "off" }, run: never }).output).toBe("");
    expect(decideDone({}, "/code/fade", { ...base, changed: () => false, run: never }).output).toBe("");
    expect(decideDone({}, "/code/other", { ...base, run: never }).output).toBe("");
  });
});

describe("what counts as the session's own change", () => {
  it("compares against the fingerprint saved at session start, so earlier uncommitted work doesn't trigger the check", () => {
    expect(sessionChanged("/code/fade", { session: "s", returns: 0, start: "abc" }, () => "abc")).toBe(false);
    expect(sessionChanged("/code/fade", { session: "s", returns: 0, start: "abc" }, () => "def")).toBe(true);
    expect(sessionChanged("/not/git", { session: "s", returns: 0, start: "abc" }, () => null)).toBe(true);
  });
});

describe("memory in a session", () => {
  it("hands out lessons at the start and credits them once with the session's outcome", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { saveLesson, readLessons, readOutcomes } = await import("@/local/memory");
    const home = mkdtempSync(join(tmpdir(), "sw-hook-mem-"));
    try {
      const { lesson } = saveLesson(home, { text: "Keep the file database on a disk that survives deploys.", slots: ["database"], source: "agent" });
      const handed: string[][] = [];
      const out = JSON.parse(startOutput(index, "/code/fade", read, "s5", (_d, _s, ids) => handed.push(ids), home));
      expect(out.hookSpecificOutput.additionalContext).toContain("Keep the file database on a disk that survives deploys. (new)");
      expect(handed).toEqual([[lesson.id]]);

      const pkg = JSON.stringify({ scripts: { test: "vitest run" } });
      const files = (file: string) => (file === "/code/fade/package.json" ? pkg : read(file));
      let state: SessionState = { session: "s5", returns: 0, lessons: [lesson.id] };
      const deps = { memoryHome: home, index, read: files, changed: () => true, env: {}, state: () => state, save: (_d: string, s: SessionState) => {
          state = s;
        }, run: () => ({ status: 0, output: "" }) };
      decideDone({ session_id: "s5" }, "/code/fade", deps);
      decideDone({ session_id: "s5" }, "/code/fade", deps);
      expect(readLessons(home)[0]).toMatchObject({ wins: 1, losses: 0 });
      expect(readOutcomes(home)).toHaveLength(1);
      expect(readOutcomes(home)[0]).toMatchObject({ run: "session:s5", passed: true, task: "session" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
