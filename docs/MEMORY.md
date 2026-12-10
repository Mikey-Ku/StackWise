# Memory: how StackWise's agents learn

Every agent StackWise starts, or that works in a StackWise project with the plugin, can leave a lesson for the next one, and every task ends with an outcome StackWise decides with the checks. Lessons that come with passing checks are handed out more; lessons that keep coming with failures are retired. Over many runs the agents working on a service get the advice that has held up on it.

This isn't training a model. Claude's weights don't change. What learns is the selection: which lessons reach which agent, scored by outcomes, like a bandit picking arms. It's deterministic, so the same history always hands out the same lessons.

## What's kept

In `~/.stackwise/memory/`:

- `lessons.json`: each lesson's text (one or two sentences, under 300 characters, no em dashes), the services (option ids) or parts (slots) it's about, who wrote it (an agent or you), wins, losses, status (active, pinned, retired), the last 10 runs it went to, and, if it says a fact is wrong, which one.
- `outcomes.jsonl`: one line per task or session outcome: the run, plan, task, part, services, passed or not, turns, cost, the error, and the lessons it was handed.

## Where lessons come from

- **Agents** save them with the `record_lesson` tool. The done check reminds Claude to when a check failed and it fixed the cause, and the loop prompt asks for it when something cost real effort. Repeats are kept once.
- **You** can pin, retire, bring back or delete one (`PATCH /api/memory`).

A lesson never changes a verdict. If it says one of StackWise's facts is wrong (`disputes_fact`), it isn't handed out at all; `get_playbook` lists it as waiting for your review, and the fact stays as it is until you check it on `/review`.

## Where they go

- **Loop runs:** each task's prompt gets the last outcome of the same task in the same plan ("the last run didn't pass: `pnpm test` still fails. Start by finding out why.", or "passed, build on what's there") and up to 3 lessons for its part's services, each with its record ("held up in 3 of 4 runs", "new", "kept by the person").
- **Interactive sessions:** the plugin's session start adds up to 3 lessons for the plan's services and remembers which.
- **`get_playbook`:** everything StackWise knows about working with one service: the sourced setup steps and their variables, what the guard holds for you on it (production deploys, remote database changes), its lessons with their pass rates, disputed facts waiting for review, and its track record across runs (tasks, passed, average turns and cost, the last error). This is how agents get good at a host: the playbook for Vercel or Supabase grows with every run that touches it.

## How outcomes count

- A loop task passes only when Claude finished without an error and StackWise's own run of the checks passes. Its lessons get a win or a loss.
- A session counts once: a win when the done check passes, a loss when it gives up after three returns.

Lessons are ranked by an upper confidence bound: the pass rate (with one pass and one failure assumed, so one try isn't 0% or 100%) plus a bonus that shrinks the more a lesson is tried. A new lesson gets tried; a proven one stays near the top; pinned ones come first. One tried 5 times with a pass rate under 35% is retired. `src/engine/lessons.ts` holds the rules; `src/local/memory.ts` the files and the runner's hooks.

## Limits

- Credit is shared: a task that passes counts for every lesson it was handed, helpful or not. Many runs average that out; a few don't.
- Two processes saving at the same moment can lose one count (each write is whole, so the file is never broken).
- Lessons are matched by service and part, not by what the task is doing.
