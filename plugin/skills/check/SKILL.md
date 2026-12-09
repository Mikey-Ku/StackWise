---
name: check
description: Check this project's stack, or one change to it, with StackWise's rules, and explain every problem, its fix, its source and the cost.
argument-hint: "[a change to check, like: swap Resend for Postmark]"
---
Without a change ($ARGUMENTS is empty): call `get_plan` and explain, in plain words, every problem with its fix and source, then the monthly and yearly cost.

With a change: find the option ids with `search_options`, then call `check_stack` with only `swap`, like `{ "email": "postmark" }`, or `compare_options` with just the part to rank the choices. Explain what changes: new problems, problems that go away, and the cost. Only call `update_plan` once the person agrees, with a one-line note saying why.

If the project has no `stackwise.plan.json`, say so and suggest `/stackwise:plan`.
