import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_TARGET_INFO, AGENT_TARGETS, vscodeAddMcpCommand, type AgentTarget } from "@/engine/agentconfig";
import { bundlePath, writeAgentSetup } from "@/local/agentsetup";
import { doneCommand } from "@/local/donecheck";
import { visualCommand } from "@/mcp/done";

/**
 * `stackwise`, run in any project folder:
 *
 *   stackwise            open StackWise on this folder's plan (starting StackWise if it isn't running)
 *   stackwise ~/code/x   the same, for another folder
 *   stackwise setup      connect Claude Code to StackWise once, so /mcp__stackwise__pair works everywhere
 *   stackwise setup --vscode | --cursor | --roo | --codex [folder]
 *                        set a project up for GitHub Copilot in VS Code, Cursor, Roo Code or Codex:
 *                        StackWise's MCP server in that agent's config, and its instructions file
 *   stackwise done [folder]
 *                        run the project's checks (the plugin's done check) and exit non-zero on a failure
 *   stackwise stop       stop the StackWise this command started
 *
 * StackWise itself runs from its own folder (this repo) on http://localhost:4310, in the background,
 * with its log and pid in ~/.stackwise (or STACKWISE_HOME), beside your plans. Opening a folder
 * sends the browser to #open=<folder>, and the page picks the folder's stackwise.plan.json, a plan
 * already linked to it, or a new one.
 */

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const URL_BASE = "http://localhost:4310";
// 127.0.0.1, not localhost, for the reason in mcpAddress (src/mcp/pairing.ts). bin/stackwise passes
// tsx StackWise's tsconfig, so "@/" imports work from any folder; this one stays a literal on purpose,
// since importing pairing.ts would load the MCP server's code just to start the app.
const MCP_URL = "http://127.0.0.1:4310/api/mcp";
const STATE = process.env.STACKWISE_HOME || path.join(os.homedir(), ".stackwise");
const PID_FILE = path.join(STATE, "server.pid");
const LOG_FILE = path.join(STATE, "server.log");

const say = (line = "") => process.stdout.write(`${line}\n`);

async function running(): Promise<boolean> {
  try {
    const response = await fetch(`${URL_BASE}/api/status`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureServer(): Promise<void> {
  if (await running()) return;
  fs.mkdirSync(STATE, { recursive: true });
  const log = fs.openSync(LOG_FILE, "a");
  say("Starting StackWise in the background...");
  const child = spawn("pnpm", ["dev"], { cwd: ROOT, detached: true, stdio: ["ignore", log, log] });
  fs.writeFileSync(PID_FILE, String(child.pid));
  child.unref();
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await running()) return;
  }
  throw new Error(`StackWise didn't start within a minute. Its log is at ${LOG_FILE}.`);
}

function openBrowser(url: string): void {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawnSync(opener, [url], { stdio: "ignore", shell: process.platform === "win32" });
}

/** The address Claude Code has for an MCP server ("" for one it starts itself), or null if it has none by that name. */
function claudeServer(name: string): string | null {
  const result = spawnSync("claude", ["mcp", "get", name], { encoding: "utf8", timeout: 30_000 });
  if (result.status !== 0) return null;
  return /^\s*URL:\s*(\S+)/m.exec(result.stdout)?.[1] ?? "";
}

async function open(folderArg: string | undefined) {
  const folder = path.resolve(folderArg ?? process.cwd());
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error(`${folder} isn't a folder.`);
  await ensureServer();
  const url = `${URL_BASE}/#open=${encodeURIComponent(folder)}`;
  openBrowser(url);
  say(`StackWise is open on ${folder}`);
  say(`  ${URL_BASE}`);
  say();
  say("To work with Claude Code on this plan, in this folder:");
  say("  claude");
  say("  /mcp__stackwise__pair");
  say("Then write to it from Ask in StackWise. (First time? Run: stackwise setup)");
}

function setup() {
  if (spawnSync("claude", ["--version"], { stdio: "ignore" }).status !== 0) {
    say("Claude Code isn't installed. Get it at https://claude.com/claude-code, then run stackwise setup again.");
    return;
  }
  // Set up before the rename, under StackWise's old name: replace it.
  if (claudeServer("whystack") !== null) spawnSync("claude", ["mcp", "remove", "--scope", "user", "whystack"], { stdio: "ignore" });
  const known = claudeServer("stackwise");
  if (known === MCP_URL) {
    say("Claude Code already knows StackWise. In any project: claude, then /mcp__stackwise__pair");
    return;
  }
  // Added at localhost before mcpAddress, which Claude Code can't reach on macOS: replace it.
  if (known !== null) spawnSync("claude", ["mcp", "remove", "--scope", "user", "stackwise"], { stdio: "ignore" });
  const added = spawnSync("claude", ["mcp", "add", "--transport", "http", "--scope", "user", "stackwise", MCP_URL], { stdio: "inherit" });
  if (added.status === 0) say("Done. In any project: claude, then /mcp__stackwise__pair");
  else say(`That didn't work. You can add it yourself: claude mcp add --transport http --scope user stackwise ${MCP_URL}`);
}

/** The folder a command acts on: the argument, else where the person ran it (pnpm runs scripts from StackWise's folder and passes the caller's in INIT_CWD). */
function folderFrom(arg: string | undefined): string {
  const folder = path.resolve(arg ?? (process.env.INIT_CWD || process.cwd()));
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error(`${folder} isn't a folder.`);
  return folder;
}

const NEXT_STEPS: Record<AgentTarget, string> = {
  vscode: "Open the folder in VS Code, open Copilot Chat in Agent mode, and start the stackwise server (MCP: List Servers in the Command Palette shows it).",
  cursor: "Open the folder in Cursor; it reads .cursor/mcp.json and AGENTS.md. Check the stackwise server is on in its MCP settings.",
  roo: "Open the folder in VS Code with Roo Code; it reads .roo/mcp.json and .roo/rules/ when the workspace opens.",
  codex: "Run codex in the folder and trust the project when asked; then run /hooks to review and trust StackWise's hooks (changed hooks are skipped until trusted).",
};

function setupAgents(targets: AgentTarget[], folderArg: string | undefined) {
  const folder = folderFrom(folderArg);
  const bundle = bundlePath(ROOT);
  if (!fs.existsSync(bundle)) throw new Error(`StackWise's MCP server isn't built at ${bundle}. Run pnpm build:plugin in ${ROOT}.`);
  const report = writeAgentSetup(folder, targets, bundle);
  say(`Set up ${targets.map((t) => AGENT_TARGET_INFO[t].name).join(", ")} in ${folder}:`);
  for (const file of report.written) say(`  ${file.status.padEnd(9)} ${file.path}`);
  for (const file of report.manual) {
    const indent = (value: unknown) => JSON.stringify(value, null, 2).replace(/\n/g, "\n    ");
    say(`  skipped   ${file.path}: it isn't plain JSON (comments?), so StackWise left it alone. Add this under "${file.key}":`);
    say(file.key === "hooks" ? `    ${indent(file.entry)}` : `    "stackwise": ${indent(file.entry)}`);
  }
  if (report.skipped) say(`  ${report.skipped}`);
  say();
  say(`The server is node ${bundle}; it needs Node 20 or newer on the PATH the editor sees.`);
  for (const target of targets) say(`${AGENT_TARGET_INFO[target].name}: ${NEXT_STEPS[target]}`);
  if (targets.includes("vscode")) {
    say();
    say("To add StackWise to your VS Code profile for every workspace instead (not done for you):");
    say(`  ${vscodeAddMcpCommand(bundle)}`);
  }
  say();
  say("What each agent can and can't enforce: docs/AGENTS.md in StackWise.");
}

function done(folderArg: string | undefined) {
  const folder = folderFrom(folderArg);
  const bundle = bundlePath(ROOT);
  const result = doneCommand(folder, process.env, undefined, fs.existsSync(bundle) ? visualCommand(bundle) : null);
  for (const line of result.lines) say(line);
  process.exitCode = result.code;
}

function stop() {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, "utf8"));
    process.kill(-pid, "SIGTERM");
    fs.rmSync(PID_FILE, { force: true });
    say("Stopped StackWise.");
  } catch {
    say("No StackWise started by this command is running. If you started it with pnpm dev, stop it there.");
  }
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const [command, arg] = args;
  if (command === "setup") {
    const flags = args.slice(1).filter((a) => a.startsWith("--"));
    const unknown = flags.filter((f) => !AGENT_TARGETS.includes(f.slice(2) as AgentTarget));
    if (unknown.length) throw new Error(`Unknown option ${unknown.join(", ")}. Use --vscode, --cursor, --roo or --codex, or nothing for Claude Code.`);
    if (!flags.length) return setup();
    return setupAgents(flags.map((f) => f.slice(2) as AgentTarget), args.slice(1).find((a) => !a.startsWith("--")));
  }
  if (command === "done") return done(arg);
  if (command === "stop") return stop();
  if (command === "help" || command === "--help" || command === "-h") {
    say("stackwise [folder]   open StackWise on a project (the current folder by default)");
    say("stackwise setup      connect Claude Code to StackWise once");
    say("stackwise setup --vscode | --cursor | --roo | --codex [folder]");
    say("                     set a project up for GitHub Copilot in VS Code, Cursor, Roo Code or Codex");
    say("stackwise done [folder]");
    say("                     run the project's checks; exits non-zero with the failing output");
    say("stackwise stop       stop the StackWise this command started");
    return;
  }
  await open(command ?? arg);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
