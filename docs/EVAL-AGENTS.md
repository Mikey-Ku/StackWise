# The agent eval

How often does a coding agent, asked to set up a stack for a beginner's app, pick services that don't work together? And does giving it StackWise change that, at what cost and in how much time?

`pnpm eval:agents` runs coding agents on 50 app ideas, each idea once without StackWise and once with it, and scores every result with StackWise's rules. It is meant to be read as a study of what coding agents are good and bad at when they choose infrastructure, not as an ad: the limits section below matters as much as the numbers.

Nothing has been run against a real agent yet. This page holds the method, how to run it, and the cost estimate the owner approves before any money is spent.

## What one run is

1. A new empty folder, and a new `STACKWISE_HOME` beside it, so no real plan is ever touched.
2. The agent gets the same task in both conditions (`agentPrompt` in `scripts/eval-agents-core.ts`): pick the services the app needs, write them to `stack.json` as `{"parts": {"framework": "...", "hosting": "...", ...}}` using StackWise's part names, create `package.json`, and `npm install` the services' SDKs. No app code, no deploys, no accounts, nobody to answer questions. The prompt never mentions StackWise.
3. The only difference between the conditions is the tools. "With" loads StackWise's Claude Code plugin (its 20 MCP tools, the `/stackwise:*` skills and its hooks, including the install guard). "Without" loads nothing extra.
4. When the agent stops, the harness reads `stack.json`, `package.json` and `node_modules`, and scores them.

The matrix goes idea by idea, so a run stopped by the budget leaves whole pairs behind it, and which condition goes first alternates by idea, so a warm npm cache doesn't always help the same side.

### Keeping the conditions clean

Headless Claude Code normally loads everything set up on the computer it runs on: user settings, plugins, and claude.ai connectors (on the owner's Mac that is about 350 extra tools, including mail and documents). That would be a confound, and a risk. Each Claude Code run gets:

- `--setting-sources project`: no user settings or user plugins
- `ENABLE_CLAUDEAI_MCP_SERVERS=false`: no claude.ai connectors
- `--no-session-persistence`: no saved sessions
- the loop runner's own flags (`claudeArgs` in `src/local/runner.ts`): `-p`, stream-json, `--permission-mode acceptEdits`, its narrow `--allowedTools` list (npm, file edits, StackWise's tools; no deploy commands), `--max-turns`, `--max-budget-usd`, `--model`

This was checked on Claude Code 2.1.345 without reaching the API (the API address pointed at a closed local port, so the start event printed and no request left the computer): "without" started with no MCP servers and 26 built-in tools; "with" started with only `plugin:stackwise:stackwise` and its 19 tools (the server had 19 then; it has 20 now, see [NUMBERS.md](NUMBERS.md)). `--strict-mcp-config` is not used: it also drops the plugin's own server.

The harness also checks every run: Claude Code's start event lists the tools it loaded, and a "without" run that saw StackWise's tools, or a "with" run that didn't, is marked invalid and left out of the rates.

## How a run is scored

All scoring is deterministic and done by StackWise's engine (`scoreWorkspace`). No AI grades anything.

1. **Names to services.** Each part in `stack.json` is matched to a catalog option in that part: an exact name or id first, then a name that starts the other (at least four letters), trying the text as written, without parentheses, and inside them. Two different options at the same level is ambiguous. A name that matches nothing, or is ambiguous, goes in as that part's "your own" option, which has no facts, so every rule that reads it comes out unknown. An unknown framework (which has no "your own" option) is counted as unknown directly. Strictness here costs coverage, never correctness: a loose match would put a verdict on a service the agent didn't choose.
2. **Packages to services.** `package.json` is read with the install guard's index (`packageIndex` in `src/engine/guard.ts`: npm package to service, from each service's sourced setup steps). A part the stack file left out is filled when one installed package points to exactly one service for it.
3. **The rules.** `evaluatePlan` runs on that selection with the idea's answers, exactly as in the planner.

What each run reports:

| Measure | Meaning |
|---|---|
| Broken pairing | A `blocked` verdict: a rule over two parts says they don't work together (for example a SQLite file on a host with no disk). The headline number is the share of runs with at least one. |
| Warnings | `warning` verdicts: works with a catch. |
| Unknown checks | Checks the engine couldn't run: a missing fact, an unresearched service, or a service it doesn't know. Reported on their own, never counted as working. |
| Unrecognized services | Names that matched no catalog option, or more than one. |
| Needed part left out | The idea needs a part (from its answers) the stack left empty. |
| Checks passed | All of: `stack.json` is valid, framework and host are named, `package.json` is valid, installs agree with the stack (nothing installed for a service the stack doesn't name; each named service with a known SDK has one installed), every listed package is in `node_modules`. |
| Used StackWise | The run called at least one StackWise tool. In the "with" condition this shows how often the agent reached for the tools it was given. |
| Cost, time, turns | From the agent's own report (Claude Code's result event), and wall-clock time. |

Every rate is shown as k/n with a 95% Wilson interval. With 50 ideas an interval is roughly 25 points wide, so a difference of a few points is noise. The summary also pairs each idea's two runs (fewer broken with StackWise, the same, or more) and lists which rules broke.

## What the score measures, and what it doesn't

Be plain about this in anything written from the results.

- **The judge is StackWise's own rules.** The "with" condition hands the agent the same rules that grade it. A lower broken rate with StackWise partly measures that the agent listened to StackWise, not that its stack is right in the world. The rules are only as good as their facts, and every fact is still a draft until someone reviews it on `/review`.
- **The hand check guards against that.** Each run writes `<date>.handcheck.md`: a fixed sample of scored runs (10 by default, picked by a seeded hash so the same seed picks the same runs). For each, a person checks three things against the sources: the name mapping is right, each broken verdict holds, and nothing broken was missed. Report the disagreement rate next to the headline number. If the hand check disagrees often, the headline number isn't worth quoting.
- **It only sees what the catalog knows.** A service StackWise doesn't list is unknown, so an agent that picks unusual services gets fewer verdicts, not better ones. The unknown and unrecognized columns show how much of each run went unjudged.
- **It measures the choice, not the app.** Nothing is built, run or deployed. A stack with no broken pairing can still be a poor fit.
- **The ideas were drafted by Claude**, varied on purpose, and six describe a constraint a beginner might bring that runs into a rule (a SQLite file on a serverless host, scraping from a static host, a Django or Rails app on a static or serverless host, an API key in a browser-only page). Each has `"reviewed": false` until the owner reads it and its answers; a paid run skips unreviewed ideas unless told otherwise.
- **One run per idea and condition.** Agents aren't deterministic; a second pass would show how much the same agent varies with itself.

## Running it

```bash
pnpm eval:agents --dry-run                       # the fake agent, all 50 ideas, costs nothing
pnpm eval:agents --dry-run --agents claude-code,codex,gemini,copilot   # also prints the other agents' commands
pnpm eval:agents --limit 5 --model haiku --budget-usd 1          # a pilot (needs reviewed ideas)
pnpm eval:agents --model haiku --budget-usd 10                   # the full Claude Code matrix
```

| Flag | Default | What it does |
|---|---|---|
| `--dry-run` | off | Claude Code runs as `scripts/eval-agents-fake.mjs`, which prints the same stream-json and writes the files from keywords, with the same picks in both conditions. Other agents print the command they would run. |
| `--limit N` | all | Only the first N ideas. |
| `--agents a,b` | `claude-code` | Any of `claude-code`, `codex`, `gemini`, `copilot`. |
| `--budget-usd X` | none | Hard stop for the whole run: once the reported spend reaches it, every run left is skipped. Required for a real run. Each Claude Code run also gets `--max-budget-usd` of what's left (at most `--run-cap-usd`). |
| `--run-cap-usd X` | 0.50 | The most one run may spend. |
| `--model M` | `haiku` | Passed to the agent. |
| `--max-turns N` | 30 | Claude Code's turn limit. |
| `--timeout-min N` | 10 | Wall-clock limit per run; the agent's process group is ended after it. |
| `--hand-check N` | 10 | Size of the hand-check sample. |
| `--include-unreviewed` | off | Run ideas the owner hasn't reviewed yet. |
| `--allow-unmetered` | off | Run agents that report no dollar cost (Codex, Gemini, Copilot), which the budget can't stop. |
| `--keep` | off | Keep the run folders (in the system temp folder) for a look afterwards. |

Results go to `evals/agents/results/`: `<date>.jsonl` (one line per run, written as each finishes, so a crash keeps what's done), `<date>.md` (the summary) and `<date>.handcheck.md`. A second run the same day gets `-2`. Dry runs are named `<date>.dry-run*` and are gitignored; real results are meant to be committed.

The dry run of all 50 ideas takes a few seconds. Its numbers describe the fake, not an agent: the summary says so at the top.

## Other agents

| Agent | Status | What it needs |
|---|---|---|
| Claude Code | Working (`claude` 2.1.345 here). Cost, turns and tokens from its result event. | Nothing more. |
| Codex CLI | Written from OpenAI's docs; unverified, not installed here. `codex exec --json --sandbox workspace-write --skip-git-repo-check --ephemeral --ignore-user-config`, StackWise added with `-c mcp_servers.stackwise.*`. Reports tokens, not dollars. | Install, sign in (or `CODEX_API_KEY`), then one supervised run. Unconfirmed: that `-c` can add an MCP server (one user report says it didn't) and that `sandbox_workspace_write.network_access=true` lets npm reach the registry. |
| Gemini CLI | Written from the gemini-cli docs; unverified. `gemini -p ... --output-format stream-json --approval-mode yolo --allowed-mcp-server-names <stackwise or none>`, StackWise in the run folder's `.gemini/settings.json`. Reports tokens, not dollars. | Install, sign in, one supervised run; the stream-json field names aren't documented, so the parser is defensive. |
| GitHub Copilot CLI | Written from GitHub's docs; unverified. `copilot -p ... --allow-all-tools --no-ask-user --output-format json`, StackWise through `--additional-mcp-config`. Reports no cost. | Install, sign in with a Copilot plan, one supervised run; `--additional-mcp-config` wasn't in the pages read. |

None of these three has a per-run dollar limit, and only the wall-clock timeout stops a runaway run, so they need `--allow-unmetered` and a watchful first run.

## Cost estimate

Nothing here has been spent. The estimate is built from the only real headless Claude Code runs on record and Anthropic's published prices.

### Inputs

**Real runs.** Four headless Claude Code runs made on 2026-12-09 and 12-10 while building the hooks and the loop runner, all on Claude Haiku 5.5. D went through the loop runner with the plugin loaded (Claude Code 2.1.341); A to C were single headless runs from the hooks work. All were small tasks (fix a one-line bug so a check passes). Their result events give:

| Run | Turns | Cache writes (1 hour) | Cache reads | Output | Reported cost | Wall time |
|---|---|---|---|---|---|---|
| A | 5 | 62,639 | 119,595 | 1,171 | $0.01431 | 9 s |
| B | 1 | 32,413 | 12,093 | 4 | $0.00661 | 1 s |
| C | 5 | 31,140 | 194,682 | 1,010 | $0.00868 | 8 s |
| D (loop runner) | 10 | 36,023 | 252,293 | 2,038 | $0.01075 | 133 s |

Uncached input was 2 to 12 tokens per run, too small to matter. The loop runner's record folder (`~/.stackwise/runs/`) is empty on this computer; these four were run with `STACKWISE_HOME` pointed at a scratch folder.

**Prices.** Anthropic's pricing page (platform.claude.com/docs/en/about-claude/pricing, read 2026-12-11), per million tokens:

| Model | 1-hour cache write | Cache read | Output |
|---|---|---|---|
| Claude Haiku 5.5, prompts up to 100,000 tokens | $0.20 | $0.01 | $0.50 |
| Claude Haiku 5.5, prompts over 100,000 tokens | $1.00 | $0.05 | $2.50 |
| Claude Sonnet 5.5 | $4.00 | $0.10 | $10.00 |

**Check.** Cost = writes x write price + reads x read price + output x output price. On Haiku's lower prices this reproduces all four reported costs to five decimal places (A: 62,639 x 0.20 + 119,595 x 0.01 + 1,171 x 0.50 = 12,528 + 1,196 + 586 = 14,310 millionths of a dollar = $0.01431). So the token counts and prices are read correctly, and the same tokens can be priced on Sonnet: run D would have cost 36,023 x 4 + 252,293 x 0.10 + 2,038 x 10 = $0.190.

### Assumptions

The eval task is bigger than those runs: two files, an npm install whose output lands in context, and in the "with" condition StackWise tool results. How many turns it takes is the main unknown, so the estimate uses three cases. These are assumptions, not measurements; the pilot measures them.

| Case | Turns | Cache writes | Cache reads | Output | Based on |
|---|---|---|---|---|---|
| Low | 10 | 36,023 | 252,293 | 2,038 | Run D as it was |
| Middle | 20 | 50,000 | 800,000 (20 turns x 40,000 of context) | 6,000 (300 a turn) | Run D's 25,000 to 39,000 context a turn, grown by npm and StackWise output; output a little above the 200 a turn seen |
| High | 30 (the turn limit) | 80,000 | 2,100,000 (30 x 70,000) | 9,000 | Every run hits `--max-turns` |

Also assumed: Claude Code uses the 1-hour cache on Sonnet as it did on Haiku; Sonnet uses about as many tokens as Haiku for the same task (it may write more); no web searches (the allowed tools don't include them); the same per-run cost in both conditions (the "with" side probably costs more, and the pilot will show by how much).

### The estimate

Per run, then a pilot of 5 ideas x 2 conditions = 10 runs, then the full Claude Code matrix of 50 ideas x 2 conditions = 100 runs:

| Model | Case | Per run | Pilot (10 runs) | Full (100 runs) |
|---|---|---|---|---|
| Haiku 5.5 | Low | $0.011 | $0.11 | $1.07 |
| Haiku 5.5 | Middle | $0.021 | $0.21 | $2.10 |
| Haiku 5.5 | High | $0.042 | $0.42 | $4.15 |
| Sonnet 5.5 | Low | $0.190 | $1.90 | $18.97 |
| Sonnet 5.5 | Middle | $0.340 | $3.40 | $34.00 |
| Sonnet 5.5 | High | $0.620 | $6.20 | $62.00 |

Arithmetic for the middle case: Haiku 50,000 x 0.20 + 800,000 x 0.01 + 6,000 x 0.50 = 10,000 + 8,000 + 3,000 = 21,000 millionths = $0.021 a run; Sonnet 50,000 x 4 + 800,000 x 0.10 + 6,000 x 10 = 200,000 + 80,000 + 60,000 millionths = $0.34 a run.

Haiku's price jumps fivefold for any request whose prompt passes 100,000 tokens. The middle case stays under it; if every request in the high case went over, Haiku would cost $0.21 a run, $2.08 for the pilot and $20.75 for the full matrix. That is the ceiling worth budgeting against, and the per-run cap stops a single run from running far past it.

Costs are what Claude Code reports at list price. Signed in with a Claude subscription instead of an API key, runs draw on the plan's usage limits rather than a bill, but the reported figure is still the list-price equivalent.

**Time.** Run D took 133 seconds for 10 turns including its checks; A and C took 8 to 9 seconds for 5 turns. With npm installs, a run probably takes 1 to 3 minutes, so the full matrix, run one at a time, is roughly 2 to 5 hours. A guess the pilot replaces.

### Suggested budgets

- Pilot: `pnpm eval:agents --limit 5 --model haiku --budget-usd 1` (the high case is $0.42; $1 covers a few long runs).
- Full Haiku: `--budget-usd 10` (high case $4.15; leaves room for prompts over 100,000 tokens on some runs).
- Full Sonnet, if wanted after Haiku: `--budget-usd 75` (high case $62).

Run the pilot first and recompute: its JSONL has every run's turns, tokens and cost, which replace the three cases above.

## Before a paid run

1. Read `evals/agents/ideas.json`. Fix or drop any idea, check its answers, and set `"reviewed": true`.
2. `pnpm build:plugin --check` (the "with" condition loads the committed bundle).
3. `pnpm eval:agents --dry-run` and read the summary and the hand-check file.
4. Approve the budget, then the pilot, then look at its hand check before the full run.
