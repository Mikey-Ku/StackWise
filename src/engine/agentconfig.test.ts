import { parse as parseToml } from "smol-toml";
import { describe, expect, it } from "vitest";
import { agentFiles, agentPackFiles, AGENT_TARGETS, BLOCK_END, BLOCK_START, codexMcpToml, loopInstructions, mcpEntry, mergeBlock, mergeCodexHooks, mergeCodexToml, mergeJsonServers, vscodeAddMcpCommand } from "./agentconfig";
import { buildProjectPack } from "./project";
import { recommend } from "./score";
import type { SharedPlan } from "./share";
import { fixtureIndex, input } from "./test-fixtures";

const bundle = "/opt/stackwise/plugin/server/stackwise.mjs";
const projectDir = "/Users/me/code/fade";
const byPath = (files: { path: string; content: string }[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));

describe("agent MCP entries", () => {
  it("runs the bundled server, naming the project with a workspace variable where the agent has one", () => {
    expect(mcpEntry("vscode", { bundle })).toEqual({ type: "stdio", command: "node", args: [bundle], cwd: "${workspaceFolder}", env: { CLAUDE_PROJECT_DIR: "${workspaceFolder}" } });
    expect(mcpEntry("cursor", { bundle })).toEqual({ type: "stdio", command: "node", args: [bundle], env: { CLAUDE_PROJECT_DIR: "${workspaceFolder}" } });
    // Roo Code and Codex have no workspace variable: they need the folder.
    expect(mcpEntry("roo", { bundle })).toBeNull();
    expect(mcpEntry("codex", { bundle, projectDir })).toEqual({ command: "node", args: [bundle], cwd: projectDir, env: { CLAUDE_PROJECT_DIR: projectDir } });
  });

  it("points at the running app's address in each agent's own words when there's no bundle", () => {
    const mcpUrl = "http://127.0.0.1:4310/api/mcp";
    expect(mcpEntry("vscode", { mcpUrl })).toEqual({ type: "http", url: mcpUrl });
    expect(mcpEntry("roo", { mcpUrl })).toEqual({ type: "streamable-http", url: mcpUrl });
    expect(mcpEntry("cursor", { mcpUrl })).toEqual({ url: mcpUrl });
    expect(codexMcpToml(mcpEntry("codex", { mcpUrl })!)).toContain(`url = "${mcpUrl}"`);
    expect(mcpEntry("vscode", {})).toBeNull();
  });
});

describe("merging into an agent's existing config", () => {
  it("sets StackWise's server and keeps every other one, and refuses a file it can't read as JSON", () => {
    const existing = JSON.stringify({ servers: { github: { type: "http", url: "https://example.com/mcp" } }, inputs: [] });
    const merged = JSON.parse(mergeJsonServers(existing, "servers", { type: "stdio", command: "node" })!);
    expect(Object.keys(merged.servers)).toEqual(["github", "stackwise"]);
    expect(merged.inputs).toEqual([]);
    expect(mergeJsonServers('{ // mine\n "servers": {} }', "servers", {})).toBeNull();
    expect(mergeJsonServers('{ "servers": [] }', "servers", {})).toBeNull();
    expect(JSON.parse(mergeJsonServers(null, "mcpServers", { command: "node" })!)).toEqual({ mcpServers: { stackwise: { command: "node" } } });
  });

  it("replaces StackWise's tables in Codex's config.toml, keeps the rest, and parses as TOML", () => {
    const table = codexMcpToml(mcpEntry("codex", { bundle, projectDir })!);
    const existing = ['model = "gpt-5"', "", "[mcp_servers.stackwise]", 'command = "old"', "", "[mcp_servers.stackwise.env]", 'X = "1"', "", "[mcp_servers.figma]", 'url = "https://mcp.figma.com/mcp"', ""].join("\n");
    const merged = mergeCodexToml(existing, table);
    expect(merged).not.toContain('command = "old"');
    expect(merged).not.toContain('X = "1"');
    const config = parseToml(merged) as { model: string; mcp_servers: Record<string, Record<string, unknown>> };
    expect(config.model).toBe("gpt-5");
    expect(config.mcp_servers.figma).toEqual({ url: "https://mcp.figma.com/mcp" });
    expect(config.mcp_servers.stackwise).toEqual({ command: "node", args: [bundle], cwd: projectDir, startup_timeout_sec: 30, env: { CLAUDE_PROJECT_DIR: projectDir } });
    expect(mergeCodexToml(merged, table)).toBe(merged);
  });

  it("keeps a path with quotes and backslashes intact in TOML", () => {
    const odd = 'C:\\Users\\me\\"odd"\\stackwise.mjs';
    const config = parseToml(codexMcpToml({ command: "node", args: [odd] })) as { mcp_servers: { stackwise: { args: string[] } } };
    expect(config.mcp_servers.stackwise.args).toEqual([odd]);
  });

  it("puts the plugin's hooks in Codex's hooks.json once, beside the person's own", () => {
    const mine = { matcher: "^Bash$", hooks: [{ type: "command", command: "./policy.sh" }] };
    const merged = mergeCodexHooks(JSON.stringify({ description: "mine", hooks: { PreToolUse: [mine] } }), bundle)!;
    const again = mergeCodexHooks(merged, bundle)!;
    expect(again).toBe(merged);
    const config = JSON.parse(merged);
    expect(config.description).toBe("mine");
    expect(config.hooks.PreToolUse).toHaveLength(2);
    expect(config.hooks.PreToolUse[0]).toEqual(mine);
    expect(config.hooks.PreToolUse[1].hooks[0].command).toBe(`node "${bundle}" guard`);
    expect(config.hooks.Stop[0].hooks[0]).toMatchObject({ command: `node "${bundle}" done`, timeout: 900 });
    expect(config.hooks.SessionStart[0].matcher).toBe("startup|resume|clear|compact");
    expect(mergeCodexHooks("not json", bundle)).toBeNull();
  });

  it("replaces only its own block in an instructions file", () => {
    const first = mergeBlock("# My app\n\nUse tabs.\n", "old words");
    expect(first).toBe(`# My app\n\nUse tabs.\n\n${BLOCK_START}\nold words\n${BLOCK_END}\n`);
    const second = mergeBlock(`${first}\nMore of mine.\n`, "new words");
    expect(second).toBe(`# My app\n\nUse tabs.\n\n${BLOCK_START}\nnew words\n${BLOCK_END}\n\nMore of mine.\n`);
    expect(mergeBlock(second, "new words")).toBe(second);
  });
});

describe("the loop as instructions", () => {
  it("names the check tools, the deploy rule and stackwise done, with no em dashes", () => {
    for (const target of AGENT_TARGETS) {
      const text = loopInstructions(target);
      for (const tool of ["check_stack", "compare_options", "update_plan", "setup_steps", "get_playbook", "start_plan", "record_lesson"]) expect(text, `${target} ${tool}`).toContain(`\`${tool}\``);
      expect(text).toContain("stackwise done");
      expect(text).toContain("Never deploy to production");
      expect(text).not.toContain("\u2014");
    }
    expect(loopInstructions("codex")).toContain("They don't hold production deploys");
    expect(loopInstructions("vscode")).not.toContain("hooks");
  });

  it("writes each agent's files where its docs say", () => {
    expect(Object.keys(byPath(agentFiles("vscode", { bundle }).files))).toEqual([".vscode/mcp.json", ".github/copilot-instructions.md"]);
    expect(Object.keys(byPath(agentFiles("cursor", { bundle }).files))).toEqual([".cursor/mcp.json", "AGENTS.md"]);
    expect(Object.keys(byPath(agentFiles("roo", { bundle, projectDir }).files))).toEqual([".roo/mcp.json", ".roo/rules/stackwise.md"]);
    expect(Object.keys(byPath(agentFiles("codex", { bundle, projectDir }).files))).toEqual([".codex/config.toml", ".codex/hooks.json", "AGENTS.md"]);
    const roo = agentFiles("roo", { bundle });
    expect(Object.keys(byPath(roo.files))).toEqual([".roo/rules/stackwise.md"]);
    expect(roo.skipped).toContain("stackwise setup --roo");
  });

  it("gives Cursor and Codex one AGENTS.md block between them, the last one's words", () => {
    const files = byPath(agentPackFiles(["codex", "cursor"], { bundle, projectDir }).files);
    expect(files["AGENTS.md"].split(BLOCK_START)).toHaveLength(2);
    expect(files["AGENTS.md"]).toContain("In Codex, StackWise's hooks");
  });

  it("shows the VS Code command for the user profile", () => {
    expect(vscodeAddMcpCommand(bundle)).toBe(`code --add-mcp '{"name":"stackwise","type":"stdio","command":"node","args":["${bundle}"]}'`);
  });
});

describe("the project pack's other agents", () => {
  const index = fixtureIndex();
  const plan = input({ saves_data: "yes", login: "yes" });
  const rec = recommend(index, plan);
  const shared: SharedPlan = { v: 1, appName: "Fade", description: "Bookings.", features: "", answers: plan.answers, size: plan.size, priority: plan.priority, builderId: "cursor", pinned: {}, notes: {} };
  const details = { appName: "Fade", description: "Bookings.", features: "", builderId: "cursor", generatedOn: "2026-12-11", planId: "fade1", plan: shared };
  const names = (files: { name: string; content: string }[]) => Object.fromEntries(files.map((f) => [f.name, f.content]));

  it("adds nothing unless asked", () => {
    const files = names(buildProjectPack(index, plan, rec.selection, details, { stackwiseRoot: "/opt/stackwise" }));
    expect(files[".vscode/mcp.json"]).toBeUndefined();
    expect(files["AGENTS.md"]).not.toContain(BLOCK_START);
  });

  it("adds VS Code's and Cursor's MCP configs and the loop to the builder's own AGENTS.md; Roo Code and Codex get instructions only", () => {
    const files = names(buildProjectPack(index, plan, rec.selection, details, { stackwiseRoot: "/opt/stackwise/", agents: ["vscode", "cursor", "roo", "codex"] }));
    expect(JSON.parse(files[".vscode/mcp.json"]).servers.stackwise.args).toEqual([bundle]);
    expect(JSON.parse(files[".cursor/mcp.json"]).mcpServers.stackwise.args).toEqual([bundle]);
    expect(files[".roo/mcp.json"]).toBeUndefined();
    expect(files[".codex/config.toml"]).toBeUndefined();
    expect(files[".roo/rules/stackwise.md"]).toContain("stackwise done");
    expect(files[".github/copilot-instructions.md"]).toContain("check_stack");
    // The builder's guide stays, with the loop after it.
    expect(files["AGENTS.md"].startsWith("# Fade")).toBe(true);
    expect(files["AGENTS.md"]).toContain(BLOCK_START);
    expect(Object.values(files).some((content) => content.includes("\u2014"))).toBe(false);
  });

  it("points VS Code at the running app when only its address is known", () => {
    const files = names(buildProjectPack(index, plan, rec.selection, details, { mcpUrl: "http://127.0.0.1:4310/api/mcp", agents: ["vscode"] }));
    expect(JSON.parse(files[".vscode/mcp.json"]).servers.stackwise).toEqual({ type: "http", url: "http://127.0.0.1:4310/api/mcp" });
  });
});
