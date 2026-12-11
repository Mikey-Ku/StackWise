---
name: build
description: Turn this project's StackWise plan into a build: the spec, setup steps, ordered tasks with a test plan each, and an agent for every part of the stack, written into the project. Use after the plan skill, when the person is ready to build.
---
1. Call `get_plan`. If there's no plan, stop and suggest the plan skill (`/stackwise:plan` in Claude Code, `$stackwise:plan` in Codex). If the plan has blocked checks, list them and ask whether to fix them first.
2. Call `export_project` with `list_only: true` and show the person which files it would write. It never replaces an existing `.env.local`, and it only writes names there, never values.
3. When they agree, call `export_project` to write the files into the project folder. Add `replace: true` only if they say so.
4. Read TASKS.md and start the first task (in Claude Code, with `/next-step`). Before each task, `get_test_plan` says how to test it.

The person's keys are theirs: never ask for, print or store a secret value.
