import fs from "node:fs";
import path from "node:path";
import { agentPackFiles, type AgentFilesResult, type AgentTarget } from "@/engine/agentconfig";

/**
 * Node-only. Writes StackWise's setup for other coding agents into a project folder (what
 * `stackwise setup --vscode | --cursor | --roo | --codex` runs). Merged files keep everything that
 * isn't StackWise's; a file that isn't plain JSON is left alone and reported with what to paste.
 */

/** The plugin's bundled MCP server in a StackWise checkout. */
export function bundlePath(stackwiseRoot: string): string {
  return path.join(stackwiseRoot, "plugin", "server", "stackwise.mjs");
}

export interface SetupReport extends AgentFilesResult {
  /** Each file written, and whether it was new, changed or already right. */
  written: { path: string; status: "created" | "updated" | "unchanged" }[];
}

export function writeAgentSetup(projectDir: string, targets: AgentTarget[], bundle: string): SetupReport {
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(projectDir, file), "utf8");
    } catch {
      return null;
    }
  };
  const result = agentPackFiles(targets, { bundle, projectDir }, read);
  const written: SetupReport["written"] = [];
  for (const file of result.files) {
    const full = path.join(projectDir, file.path);
    const before = read(file.path);
    if (before === file.content) {
      written.push({ path: file.path, status: "unchanged" });
      continue;
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, file.content);
    written.push({ path: file.path, status: before === null ? "created" : "updated" });
  }
  return { ...result, written };
}
