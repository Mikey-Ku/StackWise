import { checkLabel, doneChecks, runChecks, shellRunner, type Runner } from "@/mcp/done";

/** A check as this command lists it: the visual check by name, others as their bare command. */
const label = (command: string) => checkLabel(command).replace(/^`|`$/g, "");

/**
 * `stackwise done [folder]`: the plugin's done check as a command any agent can run. It runs the
 * same checks (STACKWISE_DONE_CHECKS, or the project's typecheck, lint and test scripts) in order,
 * stops at the first failure, and exits non-zero with that check's last lines. Unlike the Stop
 * hook it keeps no session state: it runs every time it's asked. `visual` is the command for the
 * visual check (the plugin bundle's `visual`), added for web apps the way the Stop hook adds it.
 */

export interface DoneResult {
  code: number;
  lines: string[];
}

export function doneCommand(dir: string, env: Record<string, string | undefined> = process.env, run: Runner = shellRunner, visual: string | null = null): DoneResult {
  const checks = doneChecks(dir, env, undefined, undefined, visual);
  if (!checks.length) {
    const why = env.STACKWISE_DONE_CHECK === "off" ? "STACKWISE_DONE_CHECK is off." : "No checks to run: package.json has no typecheck, lint or test script, and STACKWISE_DONE_CHECKS isn't set.";
    return { code: 0, lines: [`StackWise's done check: ${why}`] };
  }
  const runs = runChecks(checks, dir, run);
  const lines = runs.map((r) => `${r.ok ? "passed" : "FAILED"}  ${label(r.command)}`);
  const failed = runs.find((r) => !r.ok);
  if (!failed) return { code: 0, lines: [...lines, `StackWise's done check passed (${runs.length} of ${checks.length}).`] };
  const skipped = checks.slice(runs.length).map((c) => c.command);
  return {
    code: 1,
    lines: [
      ...lines,
      ...(skipped.length ? [`not run  ${skipped.join(", ")} (after a failure, later checks often fail for the same reason)`] : []),
      "",
      `StackWise's done check: ${checkLabel(failed.command)} failed, so the work isn't finished yet. Fix the cause (not the check), then run stackwise done again.`,
      "Last lines of its output:",
      failed.tail ?? "",
    ],
  };
}
