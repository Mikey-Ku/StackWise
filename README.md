<h1 align="center">StackWise</h1>

<p align="center">
  <strong>Checks which services in an app's stack work together, from sourced facts, and makes AI coding agents stick to the plan.</strong>
</p>

<p align="center">
  <a href="https://github.com/Mikey-Ku/StackWise/actions/workflows/ci.yml"><img src="https://github.com/Mikey-Ku/StackWise/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="https://img.shields.io/badge/TypeScript-Next.js%2016-3178C6?logo=typescript&logoColor=white" alt="TypeScript, Next.js 16">
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-D97757" alt="Claude Code plugin">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
</p>

<p align="center">
  <img src="docs/images/stackwise-flow.gif" width="900" alt="Describing an app, confirming the guesses, the plan on the canvas, a part's details, the right-click menu and the export">
</p>

AI coding agents pick a host, a database, a login service and a payment provider from memory, and they don't always know that a host that goes to sleep can't run background jobs, or that two services need the same account. StackWise answers that question from facts instead: each service is a JSON file of facts with a source link and a date, rules say what those facts mean together, and a search ranks the stacks that pass. A beginner sees the result as a plan on a canvas, with a reason and a source behind every line. A coding agent gets the same engine as 20 tools over the Model Context Protocol (MCP), the standard way agents call outside tools, and the Claude Code plugin's hooks hold it to the plan: installs the rules reject are stopped, production deploys wait for a yes, and "done" means the project's checks and a headless Chrome check actually passed. Rules make every verdict; the AI model only reads, explains and drafts.

**[Watch the 85-second demo](https://michaelkujr.me/projects/stackwise/)** (captioned, no sound needed). StackWise runs on your own computer; there is no hosted copy. **Not measured yet:** whether coding agents choose fewer broken stacks with StackWise than without. The harness is built, the paid run has not been made ([How well it works](#how-well-it-works)).

## Highlights

<table>
  <tr>
    <td align="center"><h3>9 / 9</h3>planted UI bugs caught by the visual check, each one a bug that passes typecheck and unit tests (12-page test app)</td>
    <td align="center"><h3>0 / 3</h3>healthy pages wrongly failed by the same check, in the same run</td>
    <td align="center"><h3>0 / 872</h3>rule and service combinations with no verdict: every pairing of researched services gets a yes, a warning or a no, and CI fails if one is "unknown"</td>
  </tr>
  <tr>
    <td align="center"><h3>557</h3>facts from 301 source pages, each with a URL and a date, across 101 services (80 fully researched)</td>
    <td align="center"><h3>20 tools, 4 hooks</h3>the MCP server agents call, and the Claude Code plugin hooks that stop rejected installs, hold deploys and check "done"</td>
    <td align="center"><h3>561 / 561</h3>tests passing in 58 files, run by GitHub Actions on every push</td>
  </tr>
</table>

Where each number comes from: [docs/NUMBERS.md](docs/NUMBERS.md) (written by `pnpm stats`) and [evals/visual/results.md](evals/visual/results.md) (written by `pnpm eval:visual`). Both commands are free and run offline.

## How it works

```mermaid
flowchart LR
  D["App description"] --> Q["Questions<br/>(you confirm each guess)"]
  F[("Facts<br/>data/options/*.json<br/>source + date")] --> R["Rules engine<br/>51 rules"]
  Q --> R
  R --> S["Branch and bound search<br/>best stack + close calls"]
  S --> C["Plan on the canvas"]
  S --> M["MCP server<br/>20 tools"]
  M --> A["Coding agent<br/>Claude Code, Codex,<br/>Copilot, Cursor, Roo Code"]
  A --> H{"Plugin hooks"}
  H -- "install the rules block" --> A
  H -- "checks or pages fail" --> A
```

1. **Facts.** Every service is a JSON file in `data/options/` with facts a person can check: a free plan's limit, a price, whether it can push live updates. Each fact has a source URL, the date it was checked, and a status (`draft` until a person confirms it on `/review`).
2. **Rules.** `data/rules/` say what facts mean together: a host that sleeps can't run background jobs; a framework that renders on the server needs a host that runs servers. A rule reads at most two parts, and a missing fact makes a check "unknown", never "works". The data test walks every rule over every fully researched service and fails if any combination comes back unknown.
3. **Search.** For your answers, size and priority, `recommend` in `src/engine/score.ts` scores stacks with branch and bound (an optimistic bound per depth prunes branches that can't win), checked against a brute-force search in `score.test.ts`. It returns the best stack, its close calls and ranked alternatives per part.
4. **AI, optionally,** has three narrow jobs: read the description (each guess must quote words that are really there, or it becomes "unclear"), explain the computed plan, and draft new facts for review. It never decides a verdict, a price or a limit.
5. **Agents** get the plan over MCP: the same engine, 20 tools, no verdicts of their own. The Claude Code plugin adds hooks: PreToolUse stops installs the rules reject and returns "ask" for production deploys; Stop reruns typecheck, lint, tests and the visual check and sends the agent back, at most 3 times.

[docs/LEARNING.md](docs/LEARNING.md) walks through the engine; [docs/DECISIONS.md](docs/DECISIONS.md) says why it's shaped this way.

## How well it works

| Check | Result | Sample | Baseline | Source |
|---|---|---|---|---|
| Visual check (done check and loop runner) | 9 of 9 planted bugs caught, 0 of 3 healthy pages failed, 12.5 s | 12 pages, 9 bug kinds | None measured: each planted bug was chosen to pass a typecheck and unit tests (fixture design) | `pnpm eval:visual`, [evals/visual/results.md](evals/visual/results.md) |
| Every pairing gets a verdict | 0 of 872 combinations unknown | 45 capability rules over 80 fully researched services, every need on | A missing fact would show "unknown"; CI fails on any | `pnpm stats`, [docs/NUMBERS.md](docs/NUMBERS.md) |
| Search is exact | branch and bound total equals brute force | fixture catalog, plain and pinned plans | brute force over every combination | `src/engine/score.test.ts` |
| Reading an existing repo into a plan (provisional) | 57 of 61 picks right (93.4% precision), 57 of 78 parts found (73.1% recall) | 24 public repos, 78 labeled parts | none yet | `pnpm eval:repo-import`, [evals/repo-import/RESULTS.md](evals/repo-import/RESULTS.md); labels not yet reviewed by a person |

**Not measured yet: coding agents with and without StackWise.** The question the project exists for is how often a coding agent picks services that don't work together, and whether StackWise changes that. The harness is built and dry-run with a fake agent (`pnpm eval:agents --dry-run`, [docs/EVAL-AGENTS.md](docs/EVAL-AGENTS.md)): 50 app ideas, each run once with and once without the plugin, scored by the rules, with Wilson intervals and a hand-check sample. No paid run has been made, so there are no results:

| | Without StackWise | With StackWise |
|---|---|---|
| Runs that picked a broken pairing | [N] of [N] | [N] of [N] |
| Cost per run | $[N] | $[N] |
| Time per run | [N] s | [N] s |

## Limits

- **The agent eval has not run.** No with/without numbers exist yet (above). Its judge will be StackWise's own rules, so a hand-checked sample is built into the method.
- **Every fact is a draft.** All 557 facts carry a source and a date, but none has been confirmed by a person on `/review` yet. "Sourced", not "verified".
- **The weekly source check has never run.** `.github/workflows/source-check.yml` needs an `ANTHROPIC_API_KEY` repository secret, which isn't set, so every scheduled run so far skipped.
- **The repo-import numbers are provisional** until the 24 cases' labels are reviewed.
- **Only Claude Code has been run live.** The Codex plugin and the setups for Copilot, Cursor and Roo Code were tested for config and tool listing only, and Copilot, Cursor and Roo Code get the plan as instructions a model can skip, not hooks ([docs/AGENTS.md](docs/AGENTS.md)).
- **The install guard knows 33 npm packages** (across 35 services), from the services' sourced setup steps, and only npm, pnpm, yarn and bun.
- **Local only.** No hosted app, no accounts, no syncing between computers. The Mac app is unsigned, Apple Silicon only, and has no published release yet.
- Lines between two parts that no rule reads say "not checked", and services outside the catalog can't be checked.

## Install

### The Mac app

No release is published yet, so build the app from a clone (see [From source](#from-source)): `pnpm app:build` writes `release/StackWise-<version>-arm64.dmg`. Open it and drag StackWise into Applications. It's built for Apple Silicon.

The app isn't signed with an Apple developer certificate, so the first time macOS says it can't check it for malware. Right-click StackWise in Applications and choose Open, or run:

```bash
xattr -d com.apple.quarantine /Applications/StackWise.app
```

StackWise lives in the menu bar. Its server runs at `http://127.0.0.1:4310` while the app is open, so a coding agent keeps its connection when you close the window; Quit stops everything. Your plans, profile and keys are in `~/.stackwise`.

The app has a terminal drawer under the canvas (Control+`, or the prompt button in the dock): real shells and Claude Code sessions as tabs, in the plan's project folder, while you look at the plan. A Claude session starts with StackWise's plugin (`--plugin-dir`) unless you've installed it. Terminals open only in project folders StackWise knows (linked to a plan, or found under your project folders), keep running while the drawer is shut, and stop when you quit.

### From source

You need Node 22.9 or newer and pnpm 12 (`corepack enable` sets it up from `package.json`).

```bash
git clone https://github.com/Mikey-Ku/StackWise.git stackwise && cd stackwise
pnpm install
pnpm dev
```

Open http://localhost:4310. Then, if you like:

```bash
pnpm link --global   # adds the `stackwise` command (run `pnpm setup` once first on a new machine)
stackwise setup      # once: connects Claude Code to StackWise
stackwise setup --vscode   # in a project: sets it up for GitHub Copilot in VS Code (or --cursor, --roo, --codex)
stackwise done       # in a project: runs its typecheck, lint and test scripts; exits non-zero on a failure
stackwise            # in any project folder: starts StackWise in the background and opens that project's plan
stackwise stop
pnpm app:build       # builds the Mac app yourself, into release/
```

Everything works without an API key. For an AI that reads your description, answers questions and explains your plan, add a key in Settings, or set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY` in `.env.local` (see `.env.example`).

## Five minutes in

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stackwise-plan-dark.png">
  <img alt="A finished plan on the canvas: the app in the middle and a card for each service, joined by checked lines" src="docs/images/stackwise-plan.png">
</picture>


1. Projects. The first page: your plans, the projects StackWise found under your folders (plan one in a click), and examples to open.
2. Describe your app, or pick a kind of app (web, iOS, Android, both, AI app, online store, internal tool). Confirm each guess; StackWise shows the exact words behind every one. Only the follow-up questions that would change the plan are asked. Pick a priority (spend $0, launch fast, learn, ready to grow), an audience size and your builder.
3. Read the canvas. Your app in the middle, with its parts in four layers: where it runs (hosting, domain), people (login, payments, email, a phone app), data (database, files, background jobs), and outside services (AI, scraping, data sources, automations, analytics, monitoring). A check on a line means the connection works, `!` a warning, a cross that it doesn't, `?` that a fact is missing. A light flows along the lines that work. Drag any part where you want it; Tidy up puts the layers back.
4. Click anything. A card opens Details: why it was picked, every check with its reason and fix, the cost at your size, a comparison with the alternatives, and the facts behind it with their sources. A line shows what travels on it: the environment variables your code reads to reach that service. Right-click for everything else: ask, swap, let StackWise pick, learn, build this with your agent.
5. Ask (Cmd+K). A chat pane beside the canvas, one conversation per plan. Pick who answers in the composer: a coding agent in your terminal, a built-in AI with a key (and which of its models), or StackWise's own facts, which need nothing.
6. The dock. Overview (problems, close calls, accounts, cost at every size), Parts (every service by part, dragged onto the canvas; 101 options, 80 fully researched) and Checklist (accounts, keys and build steps to tick off).
7. Settings. Account (your name, where plans live), General (what a new plan starts with, the folders StackWise looks in), Appearance, Models (who answers in Ask; a key and a model per built-in AI) and Agents (your coding agents, one Connect button for Claude Code, and the MCP server's status).
8. Build it. Connect your agent and tell it to build from the plan, or export a project pack: the spec, setup, decisions, tasks with their tests, `.env.example`, and for Claude Code an agent per part, skills and `.mcp.json`.


## Work with a coding agent

StackWise is an MCP server, so your agent uses its rules instead of guessing. In Settings, Agents, press **Connect to StackWise** on Claude Code (any agent that speaks MCP can use the same address):

```bash
claude mcp add --transport http --scope user stackwise http://127.0.0.1:4310/api/mcp
```

Then, in Claude Code: "check my StackWise plan and fix the warnings", "add web scraping and compare the options", "build the payments task". The agent can check any stack, compare options, price a plan, get setup steps, read the plan you have open and change it (its changes appear on the canvas with its reason; Undo reverses them), and get every task's build brief and test plan. Run `/mcp__stackwise__pair` and you can write to it from Ask while it works in your repo.

Every task comes with a test plan: what to check, how to keep the real service out of the tests, what not to test, and the limits StackWise knows for that service, so a test never charges a card, sends real mail or spends AI credit. The same plan is in the exported TASKS.md and in each part's build agent.

The tool reference, with an example call and response for each tool, is in [docs/MCP.md](docs/MCP.md).

### Projects that already exist

Point StackWise at a project you already have and it proposes the plan: on the Projects page, **Make a plan from this folder** on a found project; for an agent, the `read_repo` tool. It reads the package files (workspaces too), config files like `vercel.json`, `fly.toml` or the Prisma schema, and the variable names in example env files, never their values. For each part it shows the service it found, the file and line that says so, and how sure it is; where two services could fill a part, or the only clue is weak, it asks instead of picking. Nothing is written until you say so. Then the project has a `stackwise.plan.json`, and the guards, the done check and loops maintain it like any planned project. See [docs/IMPORT.md](docs/IMPORT.md); `pnpm eval:repo-import` measures it on public repos (labels not yet reviewed, so the numbers are provisional).

### Agent loops

A loop is part of the plan: a goal, the build tasks it covers, the commands that prove it's done, a budget and a turn limit. StackWise checks it by plain rules (tasks that exist, what each needs first, no check that deploys) and runs it by starting headless Claude Code for each task, in order or, for tasks that don't depend on each other, at the same time in git worktrees. A task passes only when StackWise's own run of the checks passes, not when the agent says so. Claude can set loops up with `design_loop`; running one is your call, from the Loops panel in the dock, which shows the loop's problems and order as you edit it and each task live while it runs. See [docs/LOOPS.md](docs/LOOPS.md).

### Memory

Agents leave lessons for the next one (`record_lesson`), and StackWise keeps score with the checks: lessons that come with passing runs are handed out more, ones that keep coming with failures are retired. `get_playbook` gives an agent everything known about one service or host: sourced setup steps, what waits for your approval, lessons with their records, and how runs on it have gone. Lessons never change a verdict. See [docs/MEMORY.md](docs/MEMORY.md).

### The Claude Code plugin

The plugin brings StackWise into any project without the app running. It needs Node 20 or newer.

```bash
claude plugin marketplace add Mikey-Ku/StackWise
claude plugin install stackwise@stackwise
```

Or, inside Claude Code: `/plugin install stackwise --marketplace Mikey-Ku/StackWise`.

- `/stackwise:plan` reads the project (README, package.json, env files), asks what it can't tell, and writes `stackwise.plan.json`. The app shows the same plan.
- `/stackwise:check [a change]` checks the stack or one swap and explains each problem with its fix, source and cost.
- `/stackwise:build` writes the spec, setup steps, tasks with their test plans and an agent per part into the project.
- The `stack-guard` agent checks and records any stack change.
- **The install guard.** Before Claude runs `npm`, `pnpm`, `yarn` or `bun` to add a package, StackWise looks up the service behind it (from the install commands in each service's sourced setup steps) and checks it against the plan. It stops the install only when the rules block that service next to the rest of the plan, or when it would quietly replace a service the plan picked, and tells Claude how to check and record the change instead. Packages StackWise doesn't know go through. The same check runs when Claude edits `package.json` by hand.
- **Live commands wait for you.** Production deploys, pushes to a remote database and new paid projects come back to you as a question; previews and local runs go through.
- **The done check.** When Claude says it's finished, StackWise runs the project's typecheck, lint and test scripts and sends Claude back with what failed, up to three times. It runs only if the session changed something.
- **The visual check.** For a web app, the done check also starts the app, opens its pages in headless Chrome, and fails on a page that errors, answers 500 or shows nothing. Screenshots are saved so Claude can look at the page, and each run says how much a page changed since the last good one. On an app with planted bugs it caught 9 of 9 and failed none of 3 healthy pages (`pnpm eval:visual`, [docs/VISUAL.md](docs/VISUAL.md)).
- **Session start.** Claude starts every session knowing the plan's stack and its open problems.

How it's built: [docs/PLUGIN.md](docs/PLUGIN.md).

### The Codex plugin

The same `plugin/` folder installs in Codex too: the same MCP server, the same three skills, and the same hooks once you trust them.

```bash
codex plugin marketplace add Mikey-Ku/StackWise
codex plugin add stackwise@stackwise
```

Start `codex` in the project folder: Codex doesn't tell a plugin's server which project it's in, so StackWise takes the folder Codex was started in. In Codex the skills are `$stackwise:plan`, `$stackwise:check` and `$stackwise:build`. Codex was not run live; only the config and manifest were tested. What Codex gets from the plugin and what from `stackwise setup --codex`: [docs/PLUGIN.md](docs/PLUGIN.md#codex).

### Copilot, Cursor, Roo Code and Codex

`stackwise setup --vscode`, `--cursor`, `--roo` or `--codex` in a project writes that agent's MCP config (starting the same bundled server as the plugin) and an instructions file that asks it to follow the plugin's loop: check the stack before installing or switching a service, never deploy without a yes, and run `stackwise done` before saying it's finished. Codex reads Claude Code's hook format, so it also gets the install guard, the done check and the session summary as real hooks. Copilot, Cursor and Roo Code get the loop as instructions only, which a model can skip. The table of what each agent can and can't enforce, and what has and hasn't been run in each, is in [docs/AGENTS.md](docs/AGENTS.md).

## Keeping the facts true

- Facts live in `data/` as sourced, dated JSON. Each one is a `draft` until a person confirms it: `/review` lists the facts the rules read first, and confirming one is a two-line diff. None has been confirmed yet.
- `pnpm check:sources` rereads each fact's source page with Claude and reports what changed. A weekly GitHub workflow is set up to run it and open a pull request, but it needs an `ANTHROPIC_API_KEY` repository secret that isn't set, so it has skipped every run so far.
- `pnpm draft:option` researches a new service into a draft file for review; `pnpm check:options -- --id <id>` checks it before it joins the catalog.

## Commands

```bash
pnpm dev              # http://localhost:4310
pnpm test             # engine, AI (with a fake client), store, MCP, scripts and data checks
pnpm check:data       # only the data checks: schemas, sources, every pair gets a verdict
pnpm check:options -- --id firecrawl   # check one option file while you write it
pnpm typecheck && pnpm lint && pnpm build
pnpm app              # the Mac app in development, on top of pnpm dev
pnpm app:build        # the dmg, into release/

pnpm stats            # counts data, rules, tools and tests into docs/NUMBERS.md (free, offline)
pnpm eval:visual      # the visual check on 12 planted-bug pages, into evals/visual/results.md (free)
pnpm eval:questions   # the question ids eval cases can grade, no AI
pnpm eval:prefill     # AI pre-fill vs the keyword baseline (needs cases in evals/)
pnpm eval:plain-llm   # how often a plain LLM picks a stack that breaks a rule
pnpm eval:agents --dry-run   # coding agents with and without StackWise on 50 app ideas (fake agent, free)
pnpm check:sources    # reread every fact's source page with Claude; --apply to update
pnpm draft:option -- --id resend --name "Resend" --slot email --website https://resend.com
pnpm build:logos      # refetch logos into public/logos; -- --only <id,id> for a few
pnpm mcp              # StackWise's MCP server over stdio
```

## Where things are

```
data/                 everything StackWise knows, as JSON
  options/*.json      one file per service, with sourced facts
  rules/              capability.json and product.json
  needs.json          the questions a beginner answers
  facts.json          what each fact means and its allowed values
  slots.json          the parts of an app
  learn.json          teaching content and glossary
  logos.json          where each option's logo comes from
  planning.json       sizes, priorities and weights, builders
  repo-signals.json   clues for reading an existing project into a plan
public/logos/         the logo files, committed
src/engine/           rules, search, cost, wiring, layers, build and test plans: no React, fully tested
src/ai/               Claude, OpenAI and Gemini: pre-fill, explain, talk (optional)
src/components/       the canvas, its panels, and the plan store
src/app/              the pages (projects, settings, learn, review) and the API routes
src/local/            ~/.stackwise: profile, library, found projects, installed agents
src/project/          a linked project folder: what it is, its env variable names, its icon
src/mcp/              the MCP server, its stdio command, plugin hooks, shared plans and pairing
src/styles/           mk-ui and its Apple theme
bin/stackwise         the `stackwise` command
electron/             the Mac app and its terminal pane (node-pty)
scripts/              evals, stats, source checker, option drafter, logo fetcher, plugin bundler
evals/                the agent eval's app ideas, repo-import cases and results, visual check results
plugin/               the Claude Code (and Codex) plugin: bundled server, hooks, skills, agent
docs/                 NUMBERS.md (generated), LEARNING.md, DECISIONS.md, MCP.md, PLUGIN.md, AGENTS.md,
                      EVAL-AGENTS.md, VISUAL.md, IMPORT.md, LOOPS.md, MEMORY.md, DATA.md, DEMO.md, images/
```

Start with [docs/LEARNING.md](docs/LEARNING.md) for how it works, and [docs/DECISIONS.md](docs/DECISIONS.md) for why it's shaped this way.

## Questions

**My agent says ECONNREFUSED, or Settings says it isn't connected.** StackWise has to be open: the Mac app, `stackwise`, or `pnpm dev`. The address must be `127.0.0.1:4310`, not `localhost` (on macOS `localhost` resolves to `::1` first, and StackWise listens only on 127.0.0.1). Settings shows each agent's connection; Connect again fixes a wrong address.

**"No plan is shared yet."** Open Ask (Cmd+K) and send the agent a message, or pick "Share this plan with agents" in the Answering menu.

**macOS says the app is damaged or can't be checked.** It isn't signed with an Apple certificate. Right-click it and choose Open, or run the `xattr` command above.

**Port 4310 is in use.** Another StackWise is running: quit the app, or `stackwise stop`. `pnpm dev` uses the same port.

**Which model answers?** Settings, Models: each built-in AI has a model picker (Claude starts on `claude-opus-5`), and the chat pane shows the model beside the answerer. The choice is saved as `STACKWISE_MODEL`, `OPENAI_MODEL` or `GEMINI_MODEL` in StackWise's `.env.local`.

**Where are my plans?** `~/.stackwise/plans/`, one JSON file each. A plan file you exported (`stackwise.plan.json`) opens with "Open plan file" on the Projects page, and a share link carries the whole plan.

**Can I use it without any AI?** Yes. Every verdict, cost, checklist, export and MCP tool works from the facts. Ask answers from the facts too.

**How do I add a service or fix a fact?** Each service is a file in `data/options/`. `pnpm draft:option` writes a first draft with Claude, `pnpm check:options` checks it, and every fact needs a source URL and a date. See [docs/DATA.md](docs/DATA.md).

**Does it send anything anywhere?** No. It listens on 127.0.0.1. The only outside calls are to an AI provider you added a key for, when you use it, and the logo fetcher when you run it.

**Intel Mac, Linux, Windows?** Run from source (the dmg is Apple Silicon only). Linux works; Windows isn't tested.

## Safety

StackWise runs on your computer, writes project files, saves AI keys for you and runs your agent's connect command, so it only answers you:

- It listens on 127.0.0.1, never on your network.
- Its API answers only StackWise's own page (checked with the Origin and Sec-Fetch-Site headers) and programs on this computer, like Claude Code. Every POST must be JSON.
- It never shows a key or env value back to the page. The Project panel writes values into your project's `.env.local` and only reports which names are set.
- Don't put it behind a proxy or on a server: it has no accounts. `STACKWISE_PAIRING=off` turns off pairing and everything that writes files.

## Contributing

Pull requests are welcome. `pnpm test && pnpm typecheck && pnpm lint` has to pass; the data tests check every fact has a source, a date and a status, every pair of options gets a verdict, and nothing uses an em dash. A new service is one file in `data/options/`; a new rule reads at most two parts and can only tighten a verdict. Facts are reviewed by a person, never confirmed by an AI.

## License

The code and data are MIT licensed (see [LICENSE](LICENSE)). Logos belong to their owners and are only used to name each service; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
