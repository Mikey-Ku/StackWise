---
name: plan
description: Start or review this project's StackWise plan, the record of which services the app uses and why. Use when a project has no stackwise.plan.json yet, or to see the current stack, its problems and its cost.
argument-hint: "[what the app does]"
---
1. If `stackwise.plan.json` exists in the project, call `get_plan` and explain in plain words: the stack part by part, every problem with its fix, and the monthly and yearly cost. Stop there.
2. Otherwise, work out what the app does: use $ARGUMENTS, the README and package.json. Call `list_parts` to see the questions, and answer only the ones you can back with what you read; ask the person about the rest in one short list.
3. Note any service the code already uses (from package.json, config and env files) as a part that's already chosen, with its option id from `search_options`.
4. Call `recommend_stack` with those answers and parts, and show the person the stack, the problems and the cost. Change anything they ask, checking each change with `check_stack`.
5. When they agree, call `start_plan` with the app's name, description, answers, the parts they chose and a one-line note. It writes `stackwise.plan.json`, which the StackWise app also shows.

StackWise decides whether services work together; never decide that yourself. Every verdict it gives has a source: pass the sources on.
