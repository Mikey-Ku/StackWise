import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, describe, expect, it } from "vitest";
import { NO_PROJECT, projectFolder } from "./stdio-server";

/**
 * The Codex side of `plugin/`: `.codex-plugin/plugin.json` and the repo's
 * `.agents/plugins/marketplace.json`. The manifest is held to the fields Codex's plugin spec
 * accepts (the plugin-creator reference and its validator, removed from openai/codex on
 * 2026-09-27 but still what the public directory's ingestion schema mirrored), every path it names
 * must exist, and the marketplace entry must point at it. Then the plugin is copied to where Codex
 * caches an installed plugin and its MCP server is started the way Codex starts one from that
 * manifest: the manifest's command and args, `cwd` resolved against the plugin root, and only
 * Codex's default environment plus the `env_vars` it names. Its hooks run from `hooks/hooks.json`
 * with CLAUDE_PLUGIN_ROOT set, as Codex sets it for plugin hooks, and with Codex's hook input.
 * Codex itself was not run: docs/PLUGIN.md says what's still unverified.
 */

const repo = path.join(__dirname, "..", "..");
const pluginDir = path.join(repo, "plugin");
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, ".codex-plugin", "plugin.json"), "utf8"));
const claudeManifest = JSON.parse(fs.readFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), "utf8"));
const marketplace = JSON.parse(fs.readFileSync(path.join(repo, ".agents", "plugins", "marketplace.json"), "utf8"));

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-codex-"));
const home = path.join(temp, "home");
// Where Codex keeps a plugin installed from a local marketplace: plugins/cache/<marketplace>/<plugin>/local.
const installed = path.join(home, ".codex", "plugins", "cache", "stackwise", "stackwise", "local");
const project = path.join(temp, "fade");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(project);
fs.cpSync(pluginDir, installed, { recursive: true });

const plan = { v: 1, appName: "Fade", description: "", features: "", answers: { saves_data: "yes", login: "yes", sends_email: "yes" }, size: "up_to_100", priority: "spend_zero", builderId: "codex", pinned: { email: "resend" }, notes: {} };
fs.writeFileSync(path.join(project, "stackwise.plan.json"), JSON.stringify({ stackwise: 1, id: "fade1", version: 1, updatedAt: "2026-12-11T00:00:00.000Z", plan }));

afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

// The spec's field lists (plugin-json-spec.md and validate_plugin.py in openai/codex at 2c351cb).
const TOP_LEVEL = ["id", "name", "version", "description", "skills", "apps", "mcpServers", "interface", "author", "homepage", "repository", "license", "keywords"];
const AUTHOR = ["name", "email", "url"];
const INTERFACE = ["displayName", "shortDescription", "longDescription", "developerName", "category", "capabilities", "websiteURL", "privacyPolicyURL", "termsOfServiceURL", "brandColor", "composerIcon", "logo", "logoDark", "screenshots", "defaultPrompt", "default_prompt"];
const INTERFACE_REQUIRED = ["displayName", "shortDescription", "longDescription", "developerName", "category"];
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
// rmcp-client's DEFAULT_ENV_VARS on Unix: all Codex passes a stdio server besides `env` and `env_vars`.
const CODEX_DEFAULT_ENV = ["HOME", "LOGNAME", "PATH", "SHELL", "USER", "__CF_USER_TEXT_ENCODING", "LANG", "LC_ALL", "TERM", "TMPDIR", "TZ"];

/** A manifest path: `./`, relative, and inside the plugin. */
function pluginPath(value: unknown): string {
  expect(typeof value).toBe("string");
  const raw = value as string;
  expect(raw.startsWith("./"), raw).toBe(true);
  const resolved = path.resolve(pluginDir, raw);
  expect(path.relative(pluginDir, resolved).startsWith(".."), raw).toBe(false);
  expect(fs.existsSync(resolved), raw).toBe(true);
  return resolved;
}

describe("the Codex manifest", () => {
  it("parses, carries only fields the spec accepts, and no hooks field", () => {
    expect(Object.keys(manifest).filter((key) => !TOP_LEVEL.includes(key))).toEqual([]);
    expect(manifest).not.toHaveProperty("hooks");
    expect(Object.keys(manifest.author).filter((key) => !AUTHOR.includes(key))).toEqual([]);
    expect(Object.keys(manifest.interface).filter((key) => !INTERFACE.includes(key))).toEqual([]);
    expect(manifest.version).toMatch(SEMVER);
    for (const field of ["name", "description"]) expect(manifest[field]).toEqual(expect.any(String));
    expect(manifest.author.name).toEqual(expect.any(String));
    for (const field of INTERFACE_REQUIRED) expect(manifest.interface[field], field).toMatch(/\S/);
    expect(manifest.interface.capabilities.length).toBeGreaterThan(0);
    // Codex shows at most 3 starter prompts and cuts each at 128 characters.
    expect(manifest.interface.defaultPrompt.length).toBeLessThanOrEqual(3);
    for (const prompt of manifest.interface.defaultPrompt) expect(prompt.length).toBeLessThanOrEqual(128);
    for (const url of [manifest.author.url, manifest.interface.websiteURL, manifest.interface.privacyPolicyURL, manifest.interface.termsOfServiceURL].filter(Boolean)) {
      expect(new URL(url).protocol).toBe("https:");
    }
  });

  it("is the same plugin as Claude Code's: name, version, repository", () => {
    expect(manifest.name).toBe(claudeManifest.name);
    expect(manifest.version).toBe(claudeManifest.version);
    expect(manifest.repository).toBe(claudeManifest.repository);
    expect(manifest.license).toBe(claudeManifest.license);
  });

  it("names only paths that exist inside the plugin", () => {
    const skills = pluginPath(manifest.skills);
    const names = fs.readdirSync(skills).filter((entry) => fs.statSync(path.join(skills, entry)).isDirectory());
    expect(names.sort()).toEqual(["build", "check", "plan"]);
    for (const name of names) {
      const text = fs.readFileSync(path.join(skills, name, "SKILL.md"), "utf8");
      const front = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
      expect(front).toMatch(new RegExp(`^name: ${name}$`, "m"));
      expect(front).toMatch(/^description: \S/m);
      // Claude Code's plugin tool ids would mean nothing in Codex.
      expect(text).not.toContain("mcp__plugin_stackwise");
    }
    for (const field of ["composerIcon", "logo", "logoDark"]) if (manifest.interface[field]) pluginPath(manifest.interface[field]);
    for (const shot of manifest.interface.screenshots ?? []) pluginPath(shot);
    const server = manifest.mcpServers.stackwise;
    const cwd = path.resolve(pluginDir, server.cwd);
    expect(cwd).toBe(pluginDir);
    for (const arg of server.args) if (arg.startsWith("./")) expect(fs.existsSync(path.resolve(cwd, arg)), arg).toBe(true);
    // Hooks come from Codex's default discovery of hooks/hooks.json, the file Claude Code reads too.
    expect(fs.existsSync(path.join(pluginDir, "hooks", "hooks.json"))).toBe(true);
  });

  it("keeps the server's own launch in Codex's terms: no ${CLAUDE_PLUGIN_ROOT}, which Codex doesn't fill in for MCP servers", () => {
    const server = manifest.mcpServers.stackwise;
    expect(JSON.stringify(server)).not.toContain("${");
    expect(server).toMatchObject({ command: "node", cwd: ".", env_vars: ["PWD"] });
    // The bundle carries the whole catalog; Codex's default startup wait is 10 seconds.
    expect(server.startup_timeout_sec).toBeGreaterThanOrEqual(30);
  });
});

describe("the Codex marketplace", () => {
  it("lists the plugin with the policy and category Codex requires, pointing at the plugin folder", () => {
    expect(marketplace.name).toBe("stackwise");
    expect(marketplace.interface.displayName).toEqual(expect.any(String));
    expect(marketplace.plugins).toHaveLength(1);
    const [entry] = marketplace.plugins;
    expect(entry.name).toBe(manifest.name);
    expect(entry.source.source).toBe("local");
    expect(entry.source.path.startsWith("./")).toBe(true);
    // A marketplace at <repo>/.agents/plugins/marketplace.json has the repo as its root.
    const target = path.resolve(repo, entry.source.path);
    expect(target).toBe(pluginDir);
    expect(fs.existsSync(path.join(target, ".codex-plugin", "plugin.json"))).toBe(true);
    expect(["AVAILABLE", "INSTALLED_BY_DEFAULT", "NOT_AVAILABLE"]).toContain(entry.policy.installation);
    expect(["ON_INSTALL", "ON_USE"]).toContain(entry.policy.authentication);
    expect(entry.category).toEqual(expect.any(String));
  });

  it("agrees with Claude Code's marketplace on the plugin's name and folder", () => {
    const claude = JSON.parse(fs.readFileSync(path.join(repo, ".claude-plugin", "marketplace.json"), "utf8"));
    expect(claude.name).toBe(marketplace.name);
    expect(path.resolve(repo, claude.plugins[0].source)).toBe(pluginDir);
  });
});

/** Starts the installed copy's server the way Codex does from the manifest, lists its tools and calls a few. */
async function codexStart(passThrough: Record<string, string>) {
  const server = manifest.mcpServers.stackwise as { command: string; args: string[]; cwd: string; env_vars: string[] };
  const codexEnv: Record<string, string> = { HOME: home, PATH: process.env.PATH ?? "", PWD: project, ...passThrough };
  const env = Object.fromEntries(Object.entries(codexEnv).filter(([name]) => CODEX_DEFAULT_ENV.includes(name) || server.env_vars.includes(name)));
  const client = new Client({ name: "codex-plugin-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: server.command, args: server.args, cwd: path.join(installed, server.cwd), env, stderr: "ignore" }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { error: Boolean(result.isError), text: (result.content as { text: string }[])[0].text };
  };
  return { client, call };
}

describe("the plugin's MCP server, started as Codex starts it", () => {
  it("serves StackWise's tools from the installed copy and finds the project through PWD", async () => {
    const { client, call } = await codexStart({});
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["check_stack", "compare_options", "recommend_stack", "update_plan", "start_plan", "get_plan", "read_repo", "export_project"]));
      expect((await call("get_plan", {})).text).toContain("Fade");
      const swap = await call("check_stack", { swap: { email: "postmark" } });
      expect(swap.error).toBe(false);
    } finally {
      await client.close();
    }
    expect(fs.existsSync(path.join(installed, "stackwise.plan.json"))).toBe(false);
  }, 30_000);

  it("without a usable PWD, still serves the tools, says why it has no project, and writes nothing into the plugin", async () => {
    const { client, call } = await codexStart({ PWD: home });
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["check_stack", "recommend_stack", "start_plan"]));
      expect((await call("get_plan", {})).text).toBe(NO_PROJECT);
      const started = await call("start_plan", { app_name: "Nope", description: "Should not be written.", note: "No project folder." });
      expect(started).toEqual({ error: true, text: NO_PROJECT });
      const checked = await call("check_stack", { stack: { framework: "nextjs", hosting: "vercel" } });
      expect(checked.error).toBe(false);
    } finally {
      await client.close();
    }
    expect(fs.existsSync(path.join(installed, "stackwise.plan.json"))).toBe(false);
    expect(fs.existsSync(path.join(home, "stackwise.plan.json"))).toBe(false);
  }, 30_000);
});

describe("the plugin's hooks, run as Codex runs plugin hooks", () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(installed, "hooks", "hooks.json"), "utf8")).hooks as Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
  // Codex sets PLUGIN_ROOT and, for Claude Code plugins, CLAUDE_PLUGIN_ROOT; it sends its own fields and no CLAUDE_PROJECT_DIR.
  const hook = (event: string, input: Record<string, unknown>) =>
    spawnSync("sh", ["-c", hooks[event][0].hooks[0].command], {
      cwd: project,
      env: { PATH: process.env.PATH ?? "", HOME: home, PLUGIN_ROOT: installed, CLAUDE_PLUGIN_ROOT: installed } as unknown as NodeJS.ProcessEnv,
      encoding: "utf8",
      input: JSON.stringify({ session_id: "codex-1", turn_id: "t1", model: "gpt-5", hook_event_name: event, cwd: project, ...input }),
    });

  it("match Codex's tool names: Bash for the shell, and apply_patch's Edit and Write aliases", () => {
    expect(new RegExp(hooks.PreToolUse[0].matcher!).test("Bash")).toBe(true);
    expect(new RegExp(hooks.PostToolUse[0].matcher!).test("Edit")).toBe(true);
  });

  it("stop an install that swaps the plan's pick and give the plan's summary at session start", () => {
    const swap = hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm install postmark" } });
    expect(swap.status).toBe(0);
    expect(JSON.parse(swap.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect(hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }).stdout).toBe("");
    // Codex's apply_patch sends a patch, not a file path: the edit hook lets it through.
    const patch = hook("PostToolUse", { tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** End Patch" } });
    expect(patch.status).toBe(0);
    expect(patch.stdout).toBe("");
    expect(JSON.parse(hook("SessionStart", { source: "startup" }).stdout).hookSpecificOutput.additionalContext).toContain("Fade");
  }, 30_000);
});

describe("projectFolder", () => {
  const root = path.join(temp, "plugin-root");
  fs.mkdirSync(root, { recursive: true });

  it("takes CLAUDE_PROJECT_DIR, then INIT_CWD, then the working folder, as before", () => {
    expect(projectFolder({ CLAUDE_PROJECT_DIR: project, PWD: home }, root, root, true)).toBe(project);
    expect(projectFolder({ INIT_CWD: project }, root, root, true)).toBe(project);
    expect(projectFolder({}, project, root, true)).toBe(project);
    // Not the plugin (pnpm mcp from StackWise's folder): the working folder, wherever it is.
    expect(projectFolder({}, root, root, false)).toBe(root);
  });

  it("for the plugin started inside its own folder, takes PWD unless it's home, the filesystem root, missing or the plugin", () => {
    expect(projectFolder({ PWD: project, HOME: home }, root, root, true)).toBe(project);
    expect(projectFolder({ PWD: home, HOME: home }, root, root, true)).toBeNull();
    expect(projectFolder({ PWD: "/", HOME: home }, root, root, true)).toBeNull();
    expect(projectFolder({ PWD: path.join(root, "server"), HOME: home }, path.join(root, "server"), root, true)).toBeNull();
    expect(projectFolder({ PWD: path.join(temp, "missing"), HOME: home }, root, root, true)).toBeNull();
    expect(projectFolder({ PWD: "relative/dir", HOME: home }, root, root, true)).toBeNull();
    expect(projectFolder({ HOME: home }, root, root, true)).toBeNull();
  });
});
