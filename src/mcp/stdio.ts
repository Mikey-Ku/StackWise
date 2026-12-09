import path from "node:path";
import { indexCatalog } from "@/engine/evaluate";
import { loadCatalog } from "@/engine/load";
import { homeRegistry } from "./registry";
import { startStdioServer } from "./stdio-server";

/**
 * `pnpm mcp`: StackWise's MCP server from StackWise's own folder, for projects exported from
 * StackWise (their .mcp.json runs `pnpm --silent --dir <StackWise> mcp`). It reads /data fresh on
 * every call, so edits show up without a restart. The plugin's bundled server is `standalone.ts`.
 */

const root = process.cwd();

startStdioServer({ root, index: () => indexCatalog(loadCatalog(path.join(root, "data"))), registry: homeRegistry(root) }).catch((error) => {
  console.error(error);
  process.exit(1);
});
