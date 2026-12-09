import path from "node:path";
import { indexCatalog, type CatalogIndex } from "@/engine/evaluate";
import { parseCatalog } from "@/engine/load";
import { stackwiseHome } from "@/local/home";
import { rawCatalog } from "./embedded-catalog";
import { runHook } from "./hook";
import { createRegistry } from "./registry";
import { startStdioServer } from "./stdio-server";

/**
 * The Claude Code plugin's one file (`plugin/server/stackwise.mjs`, built by `pnpm build:plugin`):
 * the catalog is inside it, so it runs anywhere Node does, without StackWise's folder.
 *
 *   node stackwise.mjs          the MCP server over stdio
 *   node stackwise.mjs guard    the PreToolUse hook that checks package installs
 *
 * Plans are the same files the app uses, in ~/.stackwise, so the app, the plugin and an exported
 * project all see one plan.
 */

let cached: CatalogIndex | null = null;
const index = () => (cached ??= indexCatalog(parseCatalog(rawCatalog())));

// The bundle sits in <plugin>/server/; exports never write inside the plugin.
const pluginRoot = path.dirname(path.dirname(path.resolve(process.argv[1] ?? ".")));

if (process.argv[2] === "guard") {
  void runHook(index);
} else {
  startStdioServer({ root: pluginRoot, index, registry: createRegistry(stackwiseHome()), plugin: true }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
