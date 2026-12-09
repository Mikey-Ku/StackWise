import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, type Plugin } from "esbuild";
import { readRawCatalog } from "@/engine/load";

/**
 * Builds the Claude Code plugin's server: src/mcp/standalone.ts, the engine and the whole catalog
 * from /data in one file, `plugin/server/stackwise.mjs`. Claude Code doesn't install a plugin's
 * dependencies reliably, so the plugin ships this file and nothing else runs.
 *
 *   pnpm build:plugin           writes the file
 *   pnpm build:plugin --check   fails if the committed file is out of date (CI runs this)
 */

const root = process.cwd();
const out = path.join(root, "plugin", "server", "stackwise.mjs");
const check = process.argv.includes("--check");

/** Swaps embedded-catalog.ts for the catalog itself, so the bundle needs no data folder. */
const embedCatalog: Plugin = {
  name: "embed-catalog",
  setup(b) {
    b.onLoad({ filter: /src[\\/]mcp[\\/]embedded-catalog\.ts$/ }, () => ({
      contents: `export function rawCatalog() { return ${JSON.stringify(readRawCatalog(path.join(root, "data")))}; }`,
      loader: "js",
    }));
  },
};

async function main() {
  const target = check ? path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-plugin-")), "stackwise.mjs") : out;
  const result = await build({
    entryPoints: [path.join(root, "src", "mcp", "standalone.ts")],
    outfile: target,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    minify: true,
    legalComments: "eof",
    metafile: true,
    // Bundled CommonJS packages still call require for Node's own modules.
    banner: { js: '// Built by `pnpm build:plugin` from StackWise\'s source. Do not edit.\nimport { createRequire as __stackwiseRequire } from "node:module";\nconst require = __stackwiseRequire(import.meta.url);' },
    plugins: [embedCatalog],
    logLevel: "warning",
  });
  const bytes = fs.statSync(target).size;
  if (check) {
    const same = fs.existsSync(out) && fs.readFileSync(out).equals(fs.readFileSync(target));
    if (!same) {
      console.error("plugin/server/stackwise.mjs is out of date. Run pnpm build:plugin and commit it.");
      process.exit(1);
    }
    console.log(`plugin/server/stackwise.mjs is up to date (${(bytes / 1024).toFixed(0)} KB).`);
    return;
  }
  const inputs = Object.keys(result.metafile.inputs).length;
  console.log(`Wrote plugin/server/stackwise.mjs: ${(bytes / 1024).toFixed(0)} KB from ${inputs} files.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
