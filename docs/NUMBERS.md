# StackWise in numbers

Written by `pnpm stats` on 2026-12-23. Do not edit by hand: rerun the command after changing data, tools or tests.

| What | Count | Where it comes from |
|---|---|---|
| Services in the catalog | 101 | `data/options/*.json` |
| Fully researched services | 80 | options with `coverage: "full"` |
| Parts of an app (slots) | 16 | `data/slots.json` |
| Facts, each with a source URL, a date and a status | 557 | every `facts` entry in `data/options/` |
| Unique source pages behind those facts | 301 | distinct `source` URLs |
| Facts still `draft` (not yet checked by a person) | 557 of 557 | `status` on each fact |
| Fact types | 54 | `data/facts.json` |
| Questions a beginner can be asked | 17 | `data/needs.json` |
| Rules | 51 (45 capability, 6 product) | `data/rules/` |
| Rule and service combinations the data check evaluates | 872 | `pairCoverage` in `src/engine/integrity.ts` |
| Of those, combinations with no verdict ("unknown") | 0 | the same walk; CI fails if this is not 0 |
| MCP tools | 20 | `listTools` on `createStackWiseServer` |
| npm packages the install guard maps to a service | 33 (across 35 services) | `packageIndex` in `src/engine/guard.ts` |
| Claude Code plugin hooks | 4 | `plugin/hooks/hooks.json` |
| Plugin skills and agents | 3 skills, 1 agent | `plugin/skills/`, `plugin/agents/` |
| Tests passing | 561 of 561, in 58 files | `vitest run` (the same suite CI runs) |

Measured results (not counts) are in their own files: the visual check in [evals/visual/results.md](../evals/visual/results.md), the repo reader in [evals/repo-import/RESULTS.md](../evals/repo-import/RESULTS.md) (provisional until its labels are reviewed). The agent eval with and without StackWise has not had a real run yet; see [EVAL-AGENTS.md](EVAL-AGENTS.md).
