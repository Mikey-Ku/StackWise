import fs from "node:fs";
import path from "node:path";
import type { CatalogIndex } from "@/engine/evaluate";
import { guardInstall, installedPackages, type GuardDecision } from "@/engine/guard";
import { PLAN_FILE } from "@/engine/names";
import { projectPlanFileSchema } from "./registry";

/**
 * The plugin's PreToolUse hook on Bash: reads Claude Code's hook input from stdin and, when the
 * command installs a package StackWise knows, decides it against the project's stackwise.plan.json.
 * Without a plan file, or for anything else, it says nothing and the call goes ahead. It never
 * fails a tool call by crashing: an error is reported on stderr and the call is allowed.
 */

export interface HookInput {
  tool_name?: string;
  tool_input?: { command?: string };
  cwd?: string;
}

/** The hook's decision for one input, or null to stay out of the way. Pure apart from reading the plan file. */
export function decideHook(index: CatalogIndex, input: HookInput, projectDir: string | undefined, readFile = (file: string) => fs.readFileSync(file, "utf8")): GuardDecision | null {
  if (input.tool_name !== "Bash" || !input.tool_input?.command) return null;
  const packages = installedPackages(input.tool_input.command);
  if (!packages.length) return null;
  const dir = projectDir ?? input.cwd;
  if (!dir) return null;
  let file;
  try {
    file = projectPlanFileSchema.parse(JSON.parse(readFile(path.join(dir, PLAN_FILE))));
  } catch {
    return null;
  }
  return guardInstall(index, file.plan, packages);
}

/** Claude Code's PreToolUse output: deny with the reason the agent reads. */
export function hookOutput(decision: GuardDecision | null): string {
  if (!decision || decision.decision === "allow") return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: decision.reason } });
}

export async function runHook(index: () => CatalogIndex) {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as HookInput;
    const out = hookOutput(decideHook(index(), input, process.env.CLAUDE_PROJECT_DIR));
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    console.error(`StackWise guard skipped: ${(error as Error).message}`);
  }
  process.exit(0);
}
