# The Claude Code plugin (and Codex)

The plugin puts StackWise inside Claude Code for any project, with no app running: the MCP server, three skills, the `stack-guard` agent, and a hook that checks package installs against the plan. The same folder is also a Codex plugin: see [Codex](#codex) below.

```bash
claude plugin marketplace add Mikey-Ku/StackWise
claude plugin install stackwise@stackwise
```

It needs Node 20 or newer on the PATH. Plans are the same files the app uses, in `~/.stackwise` (or `STACKWISE_HOME`), so a plan started from the plugin shows up in the app and the other way round.

## What's in it

| Path | What it does |
|---|---|
| `.claude-plugin/marketplace.json` (repo root) | The marketplace: one plugin, `source: ./plugin` |
| `plugin/.claude-plugin/plugin.json` | Name, version, description, icon |
| `plugin/.mcp.json` | Starts `node ${CLAUDE_PLUGIN_ROOT}/server/stackwise.mjs` |
| `plugin/server/stackwise.mjs` | The server, the engine and the whole catalog in one file (about 1.2 MB) |
| `plugin/hooks/hooks.json` | PreToolUse on Bash: `node .../stackwise.mjs guard` |
| `plugin/skills/plan` | `/stackwise:plan`: reads the project (`read_repo`), asks what it can't tell, `start_plan` writes `stackwise.plan.json` |
| `plugin/skills/check` | `/stackwise:check [change]`: the stack or one swap, with fixes, sources and cost |
| `plugin/skills/build` | `/stackwise:build`: `export_project` writes the spec, tasks with test plans and an agent per part |
| `plugin/agents/stack-guard.md` | Checks and records any stack change |

The same bundled server runs in GitHub Copilot, Cursor, Roo Code and Codex through `stackwise setup --vscode|--cursor|--roo|--codex` (Codex can also install this folder as a plugin, below), and Codex runs the hooks too, since it reads Claude Code's hook format: see [AGENTS.md](AGENTS.md).

## Why one bundled file

Claude Code copies a plugin into its cache and only installs dependencies when the plugin has a lockfile, with a 60-second limit. StackWise's server needs the MCP SDK, Zod and the catalog in `data/`, none of which would be there. `pnpm build:plugin` (`scripts/build-plugin.ts`) bundles `src/mcp/standalone.ts` with esbuild and swaps `src/mcp/embedded-catalog.ts` for the catalog itself, so the file runs anywhere Node does. It's committed, and CI runs `pnpm build:plugin --check` so it can't fall behind the source. `src/mcp/standalone.test.ts` starts the committed file from an empty folder, lists its tools, starts a plan and runs the hook.

## The install guard

Before Claude runs a Bash command, the hook reads it from stdin. If the command adds packages with npm, pnpm, yarn or bun, and the project has a `stackwise.plan.json`, StackWise looks up the service behind each package and checks it:

1. **Which service.** Each option's setup steps are sourced text like "Install the Supabase client with npm install @supabase/supabase-js". `packageIndex` reads the install commands out of them, so the map from package to service comes from the same sourced facts as everything else (33 packages across 35 services today; `pnpm stats` writes the current count to [NUMBERS.md](NUMBERS.md)). One package can belong to several services (Supabase's client serves its database, login and storage).
2. **Already in the plan.** If the plan uses any service the package is for, the install goes through.
3. **Where it would go.** For each part the service can fill, the rules run with it in that part. If no rule blocks it and the part is empty, the install goes through.
4. **Otherwise it stops** with a reason Claude reads: the rule that blocks it with its source, or which of the plan's picks it would replace, and how to go on (`check_stack` with the swap, ask the person, `update_plan`). Once the plan has the service, the same install goes through.

Packages StackWise doesn't know, commands that install nothing (`npm install` alone) and projects without a plan file are never touched. The hook always exits 0; an error is written to stderr and the call goes ahead, so a bug in StackWise can't stop Claude from running commands.

The guard never decides compatibility on its own. It runs the same `evaluatePlan` as the planner, and the AI only reads the result.

## The other hooks

All four hooks run the same bundle (`node stackwise.mjs <event>`, `src/mcp/hook.ts`), act only in a project with a `stackwise.plan.json`, and exit 0 whatever happens.

- **Live commands wait for you** (`guard`, PreToolUse on Bash). A production deploy (`vercel --prod`, `netlify deploy --prod`, `fly deploy`, `railway up`, `wrangler deploy`, `firebase deploy`), a push to a remote database (`supabase db push`), a new Supabase project or a change to Vercel's env vars comes back as "ask", so Claude Code asks you first. Previews and local runs go through. In a headless run nobody can say yes, so these never run there. The list is `LIVE_COMMANDS` in `src/engine/guard.ts`.
- **package.json edited by hand** (`edit`, PostToolUse on Edit, Write and MultiEdit). The packages the file now lists go through the install guard. The edit has already happened, so a problem comes back as feedback telling Claude to take the package back out.
- **The done check** (`done`, Stop; `src/mcp/done.ts`). When Claude tries to finish, StackWise runs the project's `typecheck`, `lint` and `test` scripts (those that exist, with the package manager its lockfile names, `CI=1`), stopping at the first failure. If one fails, Claude is sent back with the command and the last 30 lines of its output, at most 3 times a session; after that it stops and you see a message. It runs only when the session changed something: the session start saves a fingerprint of the git tree (HEAD, status, diff, leaving out `.stackwise/`), and an unchanged tree skips the check, so work left uncommitted before the session doesn't trigger it. `STACKWISE_DONE_CHECKS` (a JSON array of commands) replaces the scripts, which is how a loop sets its own check; `STACKWISE_DONE_CHECK=off` turns it off. For a web app the visual check runs last: it starts the app, opens its pages in headless Chrome and fails on errors or blank pages, with screenshots Claude can open ([VISUAL.md](VISUAL.md)).
- **Session start** (`start`, SessionStart). Claude gets a few lines: the app, the stack with who picked each part, open problems, and how the guards work. It also saves the fingerprint the done check compares against.

Checked headless with Haiku in a throwaway git project whose `add` subtracted: asked only to say hello, nothing ran; asked to add `mul`, the done check failed, Claude fixed `add` (not the check) and the check passed.

## Projects exported from the plugin

`export_project` in plugin mode (`ProjectOptions.plugin`) writes no `.mcp.json`: the plugin already gives every project the server, and a second copy would show Claude every tool twice. The exported agents and `.claude/settings.json` name the plugin's tools (`mcp__plugin_stackwise_stackwise`), and CLAUDE.md names the plugin's pair prompt.

## Checking it by hand

```bash
pnpm build:plugin
claude plugin validate ./plugin
claude plugin validate .
# In a throwaway project with a stackwise.plan.json:
STACKWISE_HOME=/tmp/sw-home claude --plugin-dir /path/to/StackWise/plugin
```

The Mac app's terminal pane does the same for you: "New Claude session" starts `claude --plugin-dir <the plugin>` in the plan's project folder (the repo's `plugin/` in development, a copy inside the app bundle when packaged), and leaves the flag out when `claude plugin list --json` shows StackWise's plugin already installed.

## Codex

Codex was not run live; only the config and manifest were tested. Codex isn't installed on the Mac this was built on, so everything below comes from OpenAI's docs and Codex's source, checked on 2026-12-11, and from `src/mcp/codexplugin.test.ts`.

```bash
codex plugin marketplace add Mikey-Ku/StackWise
codex plugin add stackwise@stackwise
```

Then start `codex` in a project folder and open a new thread. The skills are `$stackwise:plan`, `$stackwise:check` and `$stackwise:build` (or pick them from `/skills`), and `/hooks` is where you review and trust the plugin's hooks.

### What Codex reads

| Path | For Codex |
|---|---|
| `.agents/plugins/marketplace.json` (repo root) | The Codex marketplace `stackwise`: one plugin, `source: { source: "local", path: "./plugin" }`, with the `policy` and `category` Codex requires |
| `plugin/.codex-plugin/plugin.json` | Name, version, interface (display name, descriptions, starter prompts, icon), `skills: ./skills/`, and the MCP server inline |
| `plugin/assets/icon.png` | The icon, where OpenAI's docs want visual assets (a copy of `.claude-plugin/icon.png`) |
| `plugin/skills/`, `plugin/hooks/hooks.json`, `plugin/server/stackwise.mjs` | Shared with Claude Code, unchanged |
| `plugin/.mcp.json`, `plugin/agents/`, `plugin/.claude-plugin/` | Claude Code only; Codex doesn't read them once the Codex manifest is there |

How Codex finds these: `codex plugin marketplace add owner/repo` takes the first of `.agents/plugins/marketplace.json`, `.agents/plugins/api_marketplace.json`, `.claude-plugin/marketplace.json` and `.cursor-plugin/marketplace.json` in the repo, so Codex reads the new file and Claude Code keeps its own. In a plugin folder, Codex takes a root `plugin.json` that declares the Agent Plugins schema first, then `.codex-plugin/plugin.json`, then `.claude-plugin/plugin.json` (`find_plugin_manifest_path` in codex-rs). Before this change Codex would have fallen back to Claude Code's manifest and default `.mcp.json`, and the server wouldn't have started: Codex fills in `${CLAUDE_PLUGIN_ROOT}` for hooks, not for MCP servers.

### The server, and how it finds the project

The manifest starts `node ./server/stackwise.mjs` with `cwd: "."`, which Codex resolves against the plugin root (the pattern OpenAI's own plugins use for a bundled Node server). `startup_timeout_sec: 30` because the bundle carries the whole catalog and Codex waits 10 seconds by default. There's no plugin-root variable for MCP servers in this format; the relative path is how the server refers to its own folder. Hooks use `${CLAUDE_PLUGIN_ROOT}`, which Codex sets for plugin hooks along with `PLUGIN_ROOT`.

Codex starts a plugin's server in the plugin's folder, passes it only its default environment (HOME, PATH, USER, SHELL and a few more) plus what the manifest names, sets no `CLAUDE_PROJECT_DIR`, and doesn't offer MCP roots. So the server can't see the project the way it does in Claude Code. The manifest passes `PWD` through (`env_vars`), which is the folder `codex` was started in, and `projectFolder` in `src/mcp/stdio-server.ts` takes it unless it's the home folder, `/`, missing, or inside the plugin. With no project the tools still work on the plan shared from the StackWise app; `start_plan` and an empty `get_plan` say why there's no project, and `read_repo` and `export_project` take the folder as `folder`. The catch: `codex --cd <folder>` started from somewhere else, or the desktop app, gives the server the wrong folder or none. `stackwise setup --codex` pins the folder instead.

Tool names: Codex puts each MCP server's tools under that server's name (historically `mcp__stackwise__check_stack`). The skills name tools bare (`get_plan`, `check_stack`), so they read the same in both agents; the Claude-only id `mcp__plugin_stackwise_stackwise` appears only in `agents/stack-guard.md`, a Claude Code agent Codex doesn't load. Where a skill uses a Claude Code feature (`$ARGUMENTS`, `/next-step`), it says so and says what to do without it. `export_project` from the plugin still writes a Claude Code pack (tool ids `mcp__plugin_stackwise_stackwise__*`); TASKS.md and the spec in it are plain Markdown either agent can follow.

### Hooks

The two sources disagree. The `plugin-creator` reference that shipped in openai/codex (`plugin-json-spec.md`, removed from the repo on 2026-09-27) lists `hooks` as a manifest field but says validation "rejects unsupported manifest fields such as `hooks`". The current page (developers.openai.com/plugins/build/plugins) says compatibility manifests can declare `hooks`, and that without a `hooks` value Codex discovers `hooks/hooks.json` by default.

So the Codex manifest has no `hooks` field, which keeps it valid under both, and Codex picks up `hooks/hooks.json` on its own: the same file Claude Code reads, with the same four commands. That's deliberate. The hooks are the loop, and Codex already reads Claude Code's hook format (see [AGENTS.md](AGENTS.md)). Codex also never runs a plugin's hooks until the person reviews and trusts them, and asks again when they change, so nothing runs that they didn't approve. Two costs, both acceptable here: OpenAI's page says plugins with lifecycle hooks aren't eligible for its public plugin directory (StackWise installs from its own marketplace, not that directory), and says plugin hooks are supported for plugins installed by hand in the Codex desktop app; whether the CLI runs them the same way is one of the things a real run has to show.

In Codex, once trusted: `guard` on Bash stops installs that break the plan (its "ask" for production deploys isn't supported there yet, so deploys aren't held); `done` on Stop sends Codex back while a check fails; `start` on SessionStart gives the plan's summary. `edit` matches Codex's `apply_patch` through its Edit and Write aliases, but `apply_patch` sends a patch instead of a file path, so the hook lets it through: package.json edits aren't checked in Codex.

### The plugin or `stackwise setup --codex`

| | Codex plugin | `stackwise setup --codex` |
|---|---|---|
| Installed | once, for every project (`codex plugin add`) | per project: `.codex/config.toml`, `.codex/hooks.json`, `AGENTS.md` |
| Needs a StackWise checkout | No: Codex caches its own copy of the plugin | Yes: the config points at the checkout's bundle |
| MCP tools | Yes | Yes |
| Project folder | the folder `codex` was started in (`PWD`) | pinned, as an absolute path in `CLAUDE_PROJECT_DIR` |
| Skills | `plan`, `check`, `build` | None |
| The loop as instructions | In the skills | A block in `AGENTS.md` |
| Install guard, done check, session summary | Hooks, after you trust the plugin's hooks | Hooks, after you trust the project and review them |
| Production deploys held | No (Codex ignores "ask") | No, same |
| Updates | `codex plugin marketplace upgrade stackwise` (not run) | Pull StackWise and run setup again |

Use one or the other in a project. With both, Codex has two servers named `stackwise` and runs every hook twice.

### What's tested, and what isn't

`src/mcp/codexplugin.test.ts`: the manifest parses and carries only the fields the plugin-creator spec's validator accepted (no `hooks`), with its required interface fields, strict semver and https URLs; every path it names exists inside the plugin, and every skill has a name and description; it's the same plugin as Claude Code's (name, version); the marketplace entry points at `plugin/` with valid policy values. Then `plugin/` is copied to where Codex caches an installed plugin, and the server is started the way Codex starts it from the manifest (its command and args, `cwd` against the plugin root, only Codex's default environment plus `PWD`): the MCP SDK's client lists its tools and reads the project's plan, and without a usable `PWD` it still serves tools, says why there's no project and writes nothing into the plugin. The hooks run from the copied `hooks/hooks.json` with `CLAUDE_PLUGIN_ROOT` set and Codex's hook input. `claude plugin validate ./plugin` and `claude plugin validate .` still pass.

Not run, because Codex isn't installed here: `codex plugin marketplace add` and `codex plugin add` against the repo; Codex accepting the manifest and showing the plugin; the skills' names in Codex (`$stackwise:plan` is read from Codex's mention syntax, not seen); whether Codex passes `PWD` the way its source reads; the hook trust prompt; whether the CLI runs plugin hooks or only the desktop app does.

Sources, checked 2026-12-11: https://developers.openai.com/plugins/build/plugins; openai/codex `codex-rs/skills/src/assets/samples/plugin-creator/references/plugin-json-spec.md` and `scripts/validate_plugin.py` at commit 2c351cb (the last before the removal); openai/codex `codex-rs/utils/plugins/src/plugin_namespace.rs`, `codex-rs/core-plugins/src/marketplace.rs`, `codex-rs/core-plugins/src/loader.rs`, `codex-rs/codex-mcp/src/plugin_config.rs`, `codex-rs/rmcp-client/src/utils.rs`, `codex-rs/hooks/src/engine/discovery.rs`, `codex-rs/cli/src/plugin_cmd.rs`; openai/plugins `plugins/creative-production/.mcp.json`.

## Limits

- Only npm, pnpm, yarn and bun installs are guarded; pip, uv, cargo and go are not.
- A package is known only when a service's setup steps name its install command.
- The live-command list is a fixed set of host CLIs; a deploy through a script (`pnpm deploy`) isn't seen.
- The done check runs the scripts as they are. A slow suite makes every finish slow (each check has 4 minutes).
- Claude Desktop and claude.ai don't run Claude Code plugins. Claude Desktop can take the same server as an MCP bundle (`.mcpb`); claude.ai needs a hosted server, which StackWise doesn't have.
