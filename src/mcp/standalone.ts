import path from "node:path";
import { indexCatalog, type CatalogIndex } from "@/engine/evaluate";
import { parseCatalog } from "@/engine/load";
import { stackwiseHome } from "@/local/home";
import { rawCatalog } from "./embedded-catalog";
import { visualCli } from "@/local/visual";
import { HOOK_EVENTS, runHook, type HookEvent } from "./hook";
import { createRegistry } from "./registry";
import { startStdioServer } from "./stdio-server";

/**
 * The Claude Code plugin's one file (`plugin/server/stackwise.mjs`, built by `pnpm build:plugin`):
 * the catalog is inside it, so it runs anywhere Node does, without StackWise's folder.
 *
 *   node stackwise.mjs          the MCP server over stdio
 *   node stackwise.mjs guard    PreToolUse on Bash: checks installs, holds live deploys
 *   node stackwise.mjs edit     PostToolUse on edits: checks package.json edited by hand
 *   node stackwise.mjs done     Stop: runs the project's checks before Claude finishes
 *   node stackwise.mjs start    SessionStart: the plan's summary for Claude
 *   node stackwise.mjs visual [folder]   the visual check: start the app, open its pages in Chrome
 *
 * Plans are the same files the app uses, in ~/.stackwise, so the app, the plugin and an exported
 * project all see one plan.
 */

let cached: CatalogIndex | null = null;
const index = () => (cached ??= indexCatalog(parseCatalog(rawCatalog())));

// The bundle sits in <plugin>/server/; exports never write inside the plugin.
const pluginRoot = path.dirname(path.dirname(path.resolve(process.argv[1] ?? ".")));

const event = process.argv[2] as HookEvent | undefined;
if (event && HOOK_EVENTS.includes(event)) {
  void runHook(index, event);
} else if ((event as string) === "visual") {
  void visualCli(process.argv[3]);
} else {
  startStdioServer({ root: pluginRoot, index, registry: createRegistry(stackwiseHome()), plugin: true }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
