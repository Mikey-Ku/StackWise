# Other coding agents: Copilot, Cursor, Roo Code, Codex

StackWise was built around Claude Code: the plugin gives it the MCP tools and four hooks that hold it to a loop (installs are checked against the plan, production deploys wait for the person, the project's checks run before it may stop, and each session starts with the plan's summary). Other agents can use the same MCP server, and some have hooks of their own, but none of them runs Claude Code's plugin. This page says, agent by agent, what StackWise can give each one, what it can't enforce there, and how to set it up.

The short version: every agent gets the tools and the loop written as instructions. Only Claude Code and Codex get the loop as hooks that run whether the agent remembers or not. Everywhere else the guards are requests, and `stackwise done` is the check any agent can be told to run.

## Setup

From a StackWise checkout with the `stackwise` command linked (`pnpm link --global`), in the project folder:

```bash
stackwise setup --vscode    # GitHub Copilot in VS Code
stackwise setup --cursor    # Cursor
stackwise setup --roo       # Roo Code
stackwise setup --codex     # Codex CLI
stackwise setup --vscode --codex ~/code/app   # several at once, or another folder
```

Each writes the agent's MCP config and its instructions file into the project. Files that are already there are merged: other MCP servers stay, and in a shared instructions file only the block between `<!-- stackwise:start -->` and `<!-- stackwise:end -->` is StackWise's. Running it again changes nothing unless StackWise's part changed. A config that isn't plain JSON (VS Code allows comments) is left alone, and the command prints the entry to paste.

Every config starts the plugin's bundled server, `node <StackWise>/plugin/server/stackwise.mjs`, so StackWise's app doesn't need to be running. It needs Node 20 or newer on the PATH the editor sees. Plans are the same files the app uses (`~/.stackwise`), so a change an agent makes shows up in the app.

The Export dialog has the same choice under "Also set up". A download doesn't know which folder it will be unzipped into, so there VS Code and Cursor get their MCP config (theirs can say "this workspace" with `${workspaceFolder}`), and Roo Code and Codex get their instructions only: run `stackwise setup --roo` or `--codex` in the folder for their server.

## What each agent gets

| | Claude Code (plugin) | GitHub Copilot in VS Code | Cursor | Roo Code | Codex CLI |
|---|---|---|---|---|---|
| MCP config | `plugin/.mcp.json` | `.vscode/mcp.json` (`servers`) | `.cursor/mcp.json` | `.roo/mcp.json` | `.codex/config.toml` `[mcp_servers.stackwise]` |
| Instructions | plugin skills, `stack-guard` agent | `.github/copilot-instructions.md` | `AGENTS.md` | `.roo/rules/stackwise.md` | `AGENTS.md` |
| StackWise's MCP tools | Yes | Yes | Yes | Yes | Yes |
| Install guard (stop a package that breaks the plan) | Hook, enforced | Instructions only | Instructions only | Instructions only | Hook, enforced (`.codex/hooks.json`) |
| Production deploys wait for the person | Hook asks the person | Instructions only | Instructions only | Instructions only | Instructions only: Codex doesn't support a hook's "ask" yet |
| package.json edited by hand | Hook | No | No | No | No (edits go through `apply_patch`, which the hook doesn't read) |
| Done check before finishing | Stop hook, sends it back up to 3 times | `stackwise done`, if it follows the instructions | `stackwise done`, same | `stackwise done`, same | Stop hook, sends it back up to 3 times |
| Plan summary and lessons at session start | Hook | No (the instructions point at `get_plan` and `get_playbook`) | No, same | No, same | Hook |
| Project named by | `CLAUDE_PROJECT_DIR` | `${workspaceFolder}` | `${workspaceFolder}` | the folder's absolute path | the folder's absolute path |

"Instructions only" means the agent is asked, in a file it reads on its own, to call `check_stack` before installing or switching a service, never to deploy without a yes, and to run `stackwise done` before saying it's finished. A model can skip an instruction; it can't skip a hook. That is the main difference between these agents for StackWise's purposes, and the reason the done check also exists as a command: it's the same check (`doneChecks` and `runChecks` in `src/mcp/done.ts`), so an agent that does run it gets the same answer the Stop hook would give.

### Why not more hooks

Copilot and Cursor have hooks too, in their own shapes, and StackWise doesn't write them yet:

- **Copilot (VS Code's Copilot harness, preview).** Hooks live in `.github/hooks/*.json`, with events like `preToolUse` and `agentStop`. A `preToolUse` hook can deny a call with a top-level `permissionDecision`, and `agentStop` can return `decision: "block"` with a reason to force another turn. StackWise's guard answers in Claude Code's shape (`hookSpecificOutput.permissionDecision`), and VS Code's docs say sharing a file location "does not establish runtime compatibility", so this needs a small adapter that hasn't been written or tested.
- **Cursor.** `.cursor/hooks.json` has `beforeShellExecution` (allow, deny or ask, so it could hold deploys) and `stop`, which can't block but can send a `followup_message` as the next prompt (5 times by default). Different input and output again, so also an adapter.
- **Roo Code.** Its docs (searched 2026-12-11) describe no hooks. Its own command approval settings are the person's control.
- **Codex** reads Claude Code's event names, matchers and output (`hookSpecificOutput.permissionDecision: "deny"`, Stop's `decision: "block"`, SessionStart's `additionalContext`), so the plugin's own commands work unchanged. Two limits: `"ask"` is "parsed but not supported yet" (Codex marks the hook failed and runs the command), so the deploy hold doesn't work there; and Codex runs a project's hooks only after you trust the project and review the hooks with `/hooks`.

### Per agent

**GitHub Copilot in VS Code.** `.vscode/mcp.json` with `servers` is the format VS Code 1.148 documents for its Local harness, with `cwd` defaulting to the workspace folder (set explicitly here, plus `CLAUDE_PROJECT_DIR`). VS Code's docs mark the Local harness deprecated, to be removed in February 2027, and point new setups at the Copilot harness, which reads a workspace-root `.mcp.json` with `mcpServers` and can forward eligible `.vscode/mcp.json` entries. StackWise doesn't write `.mcp.json` for Copilot because Claude Code reads the same file: with the plugin installed, every StackWise tool would show up twice there. When the Local harness goes, this is the file to move to. To add StackWise to your VS Code profile for every workspace instead of one project, the setup prints the command (it isn't run for you):

```bash
code --add-mcp '{"name":"stackwise","type":"stdio","command":"node","args":["<StackWise>/plugin/server/stackwise.mjs"]}'
```

Copilot reads `.github/copilot-instructions.md` (or `AGENTS.md`) from the repository root.

**Cursor.** `.cursor/mcp.json` uses `mcpServers`, with `${workspaceFolder}` filled in for `env`. Cursor reads `AGENTS.md` at the project root.

**Roo Code.** `.roo/mcp.json` uses `mcpServers` with an optional `cwd`. Its docs list no `${workspaceFolder}` variable (only `${env:NAME}` in `args`), so the setup writes the folder's absolute path. Roo reads every file in `.roo/rules/` (and `AGENTS.md` at the root, unless `roo-cline.useAgentRules` is off); StackWise's rules are their own file there.

**Codex CLI.** Codex reads `[mcp_servers.<name>]` from `.codex/config.toml` in trusted projects (or `~/.codex/config.toml` for every project, which StackWise doesn't touch). The table gets `startup_timeout_sec = 30` because the bundle carries the whole catalog and Codex's default is 10 seconds. Hooks go in `.codex/hooks.json` so they merge as JSON; if you already keep hooks inline in the same layer's `config.toml`, Codex loads both and warns. `codex mcp add stackwise -- node <StackWise>/plugin/server/stackwise.mjs` is the user-level alternative.

A server started by these configs is the plugin's server, so `export_project` from it writes a Claude Code pack in plugin mode (tool names `mcp__plugin_stackwise_stackwise__*`). The other agents' own files come from `stackwise setup`, not from `export_project`.

## `stackwise done`

```bash
stackwise done            # in the project
stackwise done ~/code/app
```

Runs the commands in `STACKWISE_DONE_CHECKS` (a JSON array), or else the project's `typecheck`, `lint` and `test` scripts with its package manager, in order, stopping at the first failure. It prints each result, and on a failure exits 1 with the last 30 lines of that check's output. `STACKWISE_DONE_CHECK=off` turns it off. Unlike the Stop hook it keeps no session state and has no return limit: it runs every time it's asked.

## What has been checked, and what hasn't

Checked here (`src/local/agentsetup.test.ts`, run in CI): `stackwise setup --vscode --cursor --roo --codex` through `bin/stackwise` into a temporary project; then each written config is started exactly as it says (command, args, cwd, env, with `${workspaceFolder}` filled in the way VS Code and Cursor document) from a folder that isn't the project, and the MCP SDK's client lists its tools and reads the project's plan. Codex's hooks are run from `.codex/hooks.json` with Codex's hook input (its extra fields, no `CLAUDE_PROJECT_DIR`): the guard denies an install that would replace the plan's email service, the session start returns the plan's summary, and the Stop hook sends the agent back with a failing test's output. `stackwise done` is run against a failing and then a passing project. `src/engine/agentconfig.test.ts` checks the formats, the merges and the instructions. The config formats were checked against each agent's docs on 2026-12-11.

Not run yet, because each needs Michael to install the editor or extension and sign in: Copilot agent mode in VS Code loading `.vscode/mcp.json` and calling a tool; Cursor; Roo Code; Codex CLI loading the config and trusting the hooks. Until those runs, the claim is "the files match the docs and the server they start works", not "it works in that agent".

## Sources

Checked 2026-12-11. Several old addresses now redirect; the page each one led to is in brackets.

- VS Code MCP configuration: https://code.visualstudio.com/docs/copilot/reference/mcp-configuration
- VS Code custom instructions: https://code.visualstudio.com/docs/copilot/customization/custom-instructions
- VS Code agent hooks: https://code.visualstudio.com/docs/copilot/customization/hooks
- GitHub Copilot hooks reference: https://docs.github.com/en/copilot/reference/hooks-configuration
- Cursor MCP: https://cursor.com/docs/context/mcp [docs.grok.com/build/agents-window/mcp]
- Cursor rules and AGENTS.md: docs.grok.com/build/agents-window/rules
- Cursor hooks: docs.grok.com/build/agents-window/hooks
- Roo Code MCP: https://docs.roocode.com/features/mcp/using-mcp-in-roo [roocodeinc.github.io/Roo-Code/features/mcp/using-mcp-in-roo]
- Roo Code custom instructions: roocodeinc.github.io/Roo-Code/features/custom-instructions
- Codex MCP: https://developers.openai.com/codex/mcp [learn.chatgpt.com/docs/extend/mcp]
- Codex hooks: https://developers.openai.com/codex/hooks [learn.chatgpt.com/docs/hooks]
