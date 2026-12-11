// electron-builder hook: puts the standalone server into the app bundle. electron-builder's own
// extraResources copy leaves out node_modules, which the server needs, so this copies the folder
// pack.cjs made (symlinks kept, all relative) into Contents/Resources/standalone before the
// bundle is signed.
//
// It also copies what the terminal pane needs (terminal.cjs): node-pty, into
// Contents/Resources/node-pty, and the Claude Code plugin, into Contents/Resources/plugin, for
// `claude --plugin-dir`. node-pty stays outside app.asar: its spawn-helper is run with
// posix_spawn, which can't run a file inside an archive. Its binary is the N-API prebuild
// (prebuilds/darwin-arm64), which loads in any Node or Electron without a rebuild for the ABI.
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");

/** node-pty's runtime files only: package.json, lib/ without tests and maps, and this Mac's prebuild. */
function copyNodePty(resources, arch) {
  const from = fs.realpathSync(path.join(root, "node_modules", "node-pty"));
  const to = path.join(resources, "node-pty");
  const prebuild = path.join("prebuilds", `darwin-${arch}`);
  for (const file of ["pty.node", "spawn-helper"]) {
    if (!fs.existsSync(path.join(from, prebuild, file))) throw new Error(`node-pty has no ${prebuild}/${file}: run pnpm install.`);
  }
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  for (const file of ["package.json", "LICENSE"]) fs.copyFileSync(path.join(from, file), path.join(to, file));
  fs.cpSync(path.join(from, "lib"), path.join(to, "lib"), { recursive: true, filter: (src) => !/\.test\.js$|\.map$/.test(src) });
  fs.cpSync(path.join(from, prebuild), path.join(to, prebuild), { recursive: true });
  // The published package ships spawn-helper without its execute bit; without it every spawn fails.
  fs.chmodSync(path.join(to, prebuild, "spawn-helper"), 0o755);
  const loaded = execFileSync(process.execPath, ["-e", `require(${JSON.stringify(to)}); console.log("ok")`], { encoding: "utf8" }).trim();
  if (loaded !== "ok") throw new Error("The copied node-pty doesn't load.");
}

exports.default = async function afterPack(context) {
  const from = path.join(root, ".next", "app-standalone");
  if (!fs.existsSync(path.join(from, "server.js"))) throw new Error("No .next/app-standalone/server.js: run node electron/pack.cjs first.");
  const app = `${context.packager.appInfo.productFilename}.app`;
  const resources = path.join(context.appOutDir, app, "Contents", "Resources");
  const to = path.join(resources, "standalone");
  fs.rmSync(to, { recursive: true, force: true });
  execFileSync("cp", ["-R", from, to]);
  const next = path.join(to, "node_modules", "next", "package.json");
  if (!fs.existsSync(next) || path.relative(to, fs.realpathSync(next)).startsWith("..")) throw new Error(`The copied standalone's node_modules/next doesn't resolve inside ${to}`);
  console.log(`  • standalone server copied into ${app}/Contents/Resources/standalone`);

  // electron-builder's Arch enum: 1 is x64, 3 is arm64.
  const arch = context.arch === 1 ? "x64" : "arm64";
  copyNodePty(resources, arch);
  console.log(`  • node-pty (darwin-${arch} prebuild) copied into ${app}/Contents/Resources/node-pty`);

  const plugin = path.join(resources, "plugin");
  fs.rmSync(plugin, { recursive: true, force: true });
  fs.cpSync(path.join(root, "plugin"), plugin, { recursive: true, dereference: true });
  console.log(`  • the Claude Code plugin copied into ${app}/Contents/Resources/plugin`);
};
