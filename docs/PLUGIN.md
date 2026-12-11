# The Claude Code plugin

The plugin puts StackWise inside Claude Code for any project, with no app running: the MCP server, three skills, the `stack-guard` agent, and a hook that checks package installs against the plan.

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

The same bundled server runs in GitHub Copilot, Cursor, Roo Code and Codex through `stackwise setup --vscode|--cursor|--roo|--codex`, and Codex runs the hooks too, since it reads Claude Code's hook format: see [AGENTS.md](AGENTS.md).

## Why one bundled file

Claude Code copies a plugin into its cache and only installs dependencies when the plugin has a lockfile, with a 60-second limit. StackWise's server needs the MCP SDK, Zod and the catalog in `data/`, none of which would be there. `pnpm build:plugin` (`scripts/build-plugin.ts`) bundles `src/mcp/standalone.ts` with esbuild and swaps `src/mcp/embedded-catalog.ts` for the catalog itself, so the file runs anywhere Node does. It's committed, and CI runs `pnpm build:plugin --check` so it can't fall behind the source. `src/mcp/standalone.test.ts` starts the committed file from an empty folder, lists its tools, starts a plan and runs the hook.

## The install guard

Before Claude runs a Bash command, the hook reads it from stdin. If the command adds packages with npm, pnpm, yarn or bun, and the project has a `stackwise.plan.json`, StackWise looks up the service behind each package and checks it:

1. **Which service.** Each option's setup steps are sourced text like "Install the Supabase client with npm install @supabase/supabase-js". `packageIndex` reads the install commands out of them, so the map from package to service comes from the same sourced facts as everything else (46 packages today). One package can belong to several services (Supabase's client serves its database, login and storage).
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

## Limits

- Only npm, pnpm, yarn and bun installs are guarded; pip, uv, cargo and go are not.
- A package is known only when a service's setup steps name its install command.
- The live-command list is a fixed set of host CLIs; a deploy through a script (`pnpm deploy`) isn't seen.
- The done check runs the scripts as they are. A slow suite makes every finish slow (each check has 4 minutes).
- Claude Desktop and claude.ai don't run Claude Code plugins. Claude Desktop can take the same server as an MCP bundle (`.mcpb`); claude.ai needs a hosted server, which StackWise doesn't have.
