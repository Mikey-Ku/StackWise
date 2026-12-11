# Agent loops

A loop is part of the plan: a goal, the build tasks it covers, the commands that prove it's done, and its limits. StackWise checks it the way it checks a stack, by plain rules you can read, and runs it by starting Claude Code for each task. StackWise starts and watches the sessions; Claude Code runs every command, under the plugin's hooks.

## What a loop holds

| Field | What it is |
| --- | --- |
| `name`, `goal` | What the loop is for. The goal goes into every task's prompt. |
| `tasks` | Build task ids from the build plan (`get_build_plan`), like `setup` or `part:login`. StackWise orders them by what each needs first. |
| `checks` | Commands that prove the work is done, like `pnpm test`. Empty means the project's own `typecheck`, `lint` and `test` scripts. |
| `maxTurns` | Turns each task's Claude may take (default 40). |
| `budgetUsd` | The most the whole run may spend. Each task gets what's left (split across a wave), through `--max-budget-usd`. |
| `parallel` | Run tasks that don't depend on each other at the same time, each in its own git worktree. |
| `model` | `haiku`, `sonnet` or `opus`; left out, Claude Code's own setting. |

Loops live in the shared plan (`plan.loops`, by `loop-<name>`), so they travel with the plan file, merge like parts, and Claude can set one up with the `design_loop` tool. Running one is always the person's call.

## How StackWise checks a loop

`checkLoop` in `src/engine/loops.ts`:

- **Blocked:** no tasks; a task that isn't in the build plan any more; a check that would deploy or change something live (the same list the guard holds).
- **Warning:** a task needs one the loop leaves out; no checks of its own; no budget; many parallel tasks with many turns each.

A blocked loop doesn't run. `waves` orders the tasks: each wave holds the tasks whose dependencies inside the loop are done, in build plan order. Without `parallel`, every wave is one task.

## How a run goes

`startRun` in `src/local/runner.ts`, through `POST /api/runs`:

1. The project needs its `stackwise.plan.json` (the route writes it if it's missing), since the hooks read the plan from there.
2. For each wave, each task gets `claude -p` with its prompt: the loop's goal, the task brief with its test plan, lessons from earlier runs (once memory is on), and how it finishes. Flags: `--output-format stream-json`, `--max-turns`, `--permission-mode acceptEdits`, the plugin (`--plugin-dir`), the budget left, and a narrow `--allowedTools` list (file tools, the package managers, `node`, `tsc`, read-only git plus `add` and `commit`, the loop's checks). Anything else is refused, since nobody is there to say yes; production deploys come back as "ask" from the guard, so they never run.
3. The loop's checks go to the done check through `STACKWISE_DONE_CHECKS`, so Claude is sent back while one fails. A check written as `stackwise visual` is the visual check ([VISUAL.md](VISUAL.md)).
4. When Claude ends, StackWise runs the checks itself. A task passes only if Claude finished without an error and the checks pass: the outcome is the checks', not the agent's word.
5. A failed task ends the run; the tasks after it are skipped. A run also ends when the budget is spent (`over-budget`) or when you stop it (every Claude it started is killed).

**Parallel waves** need a git repo with a commit and nothing uncommitted (StackWise's own files aside); otherwise the run says why and goes one task at a time. Each task gets a worktree in `~/.stackwise/worktrees/<run>/` on branch `stackwise/<run>/<task>`. When the wave passes, the branches merge into the project one at a time (`--no-ff`); a conflict stops the run and keeps the branch for you.

Runs are kept in `~/.stackwise/runs/<id>.json` (status, cost, each task's status, turns, cost, last activity, Claude's closing words, the checks), with Claude's raw stream in `<id>.log.jsonl`. A run left "running" by a StackWise that quit shows as stopped.

## In the app

The Loops panel in the dock (with advanced tools on, or once the plan has a folder or a loop) lists the plan's loops. **New loop** starts from every build task, the project's own checks, one at a time. Editing one: name, goal, the tasks (the build plan's, in its order), checks one per line, max turns, a budget in dollars, the parallel switch and the model. What `checkLoop` finds shows under it as you type (blocked in red, warnings in amber, each with its fix), then the order the tasks run in, wave by wave. Changes are undoable like other plan changes; a field that doesn't fit (a budget under $0.05, say) is marked and isn't saved.

**Run** stays off while something is blocked, while the plan has no project folder ("Link the project folder in the Project panel first"), or while a run is going. It asks once, with the money in the sentence ("Runs Claude Code on ~/Projects/app, up to $5.00", or that there's no budget), saves the plan to disk (the server reads the loop from `~/.stackwise/plans`), and starts. The run shows at the top of the panel, checked every 1.5 seconds: its status, the cost against the budget, each task with its last action, turns, cost, its error or what Claude said (folded) and any failed check's output, and the note when parallel was turned off. Stop ends it. Past runs are listed below; click one to see it.

On the canvas the part each running task belongs to gets a pulsing ring, and a moment of green or red when its task passes or fails. The cards read this through context (`RunCardsContext` in `useLoopRuns.ts`), so polling never rebuilds the nodes.

To try it without spending anything, start StackWise with `STACKWISE_CLAUDE_BIN` set to a fake `claude` (like the one in `src/local/runner.test.ts`) and a throwaway `STACKWISE_HOME`.

## The API

- `GET /api/runs?plan=<id>`: a plan's runs, newest first. `GET /api/runs?id=<run>`: one run.
- `GET /api/runs?plan=<id>&loop=<loop>`: the loop's problems and waves without running it.
- `POST /api/runs` with `{ planId, loopId, folder }`: start. The folder goes through the same checks as `export_project`.
- `DELETE /api/runs?id=<run>`: stop.

All local only.

## Checked

`src/engine/loops.test.ts` (checks, waves, the prompt) and `src/local/runner.test.ts` (a fake `claude` that writes and commits a file and prints stream-json: order, cost, a check that fails after Claude says it's done, the budget, parallel worktrees merged back, uncommitted work, stopping). One real run with Haiku in a throwaway project whose `add` subtracted: one task, `npm test` as the check, $0.25 budget. It passed for $0.011 in 10 turns, with the fix committed.

## Limits

- The runner lives in StackWise's server process: quitting StackWise stops its runs.
- The packaged Mac app doesn't carry the plugin folder; set `STACKWISE_PLUGIN_DIR` or install the plugin in Claude Code.
- A loop can't run things on hosts: deploys are yours.
