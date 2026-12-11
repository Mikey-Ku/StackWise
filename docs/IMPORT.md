# Plans for projects that already exist

StackWise started out planning new apps. It can also read a project you already have and propose its plan: which service fills each part, the file and line that says so, and how sure it is. Once the project has a `stackwise.plan.json`, the guards, the done check and the loops work on it like on any planned project.

## Three ways in

- **The Projects page.** Under "On this computer", a project with no plan file has **Make a plan from this folder**. StackWise reads the folder and shows what it found, part by part, with the evidence. Parts it couldn't settle come as questions with a menu (or "Leave it empty for now"). **Make the plan** writes `stackwise.plan.json` into the folder and opens the plan on the canvas.
- **Over MCP: `read_repo`.** An agent calls it with a `folder` (or none, for the project it runs in). It returns what was found, the questions and what wasn't found; nothing is written. With `write: true` (only once the person said so) and their answers in `parts`, it saves the plan and writes the plan file. See [docs/MCP.md](MCP.md).
- **`POST /api/repo`** with `{ "path": "<folder>" }`, and `write`, `choices` and `appName` to make the plan. This computer only.

All three refuse folders outside your home folder, hidden and system folders, and StackWise's own folder (the same rules as `export_project`), and never replace an existing plan file.

## What it reads

| Source | What it looks at |
| --- | --- |
| `package.json`, every one (workspaces too) | dependency names and their lines |
| `requirements*.txt`, `pyproject.toml` | Python package names |
| config files | `vercel.json`, `netlify.toml`, `fly.toml`, `wrangler.toml`, `render.yaml`, `railway.json` or `.toml`, `.do/app.yaml`, `amplify.yml`, `Dockerfile`, `Procfile`, `supabase/config.toml` and `supabase/migrations/`, `convex/schema.ts`, `firestore.rules`, `pubspec.yaml`, `manage.py`, `go.mod` |
| a few lines in small text files | the Prisma `provider`, the Drizzle `dialect`, `firebase.json`, `Gemfile`, `composer.json`, `pom.xml`, `build.gradle`, `*.csproj`, GitHub Actions workflows |
| example env files | the variable NAMES in `.env.example`, `.env.local.example`, `.env.sample` and the like |

It never opens `.env`, `.env.local`, `.env.production` or any file meant to hold values, and from the example files it keeps the names only. It skips `node_modules`, build output, caches and hidden folders (except `.github` and `.do`), never follows a symlink, reads files under 256 KB, and stops after 20,000 files (the result says so when it does).

## How it decides

Every clue lives in `data/repo-signals.json`: the option it points to, the thing to look for, and whether it's strong or weak.

- **Strong:** the service's own package (`stripe`, `@clerk/nextjs`) or its own config file (`fly.toml`).
- **Weak:** an env variable name (`STRIPE_SECRET_KEY`, matched after `NEXT_PUBLIC_`, `VITE_` and similar are taken off), or an SDK several services share (`@supabase/supabase-js` serves Supabase's database, login and storage; the S3 SDK serves S3 and R2).

Per part, each option with a clue gets a confidence: **high** with a strong clue, **medium** with two different weak ones, **low** with one weak one. A part gets an option only when exactly one candidate is at the top level and it's high or medium. Otherwise:

- Two candidates at the same level (a `vercel.json` and a `fly.toml`): a question, nothing picked.
- One low candidate: a question ("Does this project use Supabase Storage? The only clue is ..."), nothing picked.
- A candidate whose every clue also points to a better-supported one drops out: the S3 SDK plus an `R2_` variable says R2, not S3.
- Inside one `package.json`, only the first framework counts (Next.js, not the Express it also lists). Two workspaces with different frameworks make a question.
- Something StackWise has no option for (Auth.js, Vercel Blob, a Postgres it can't place) is listed as seen, and the part stays empty.

The plan that comes out pins what was found and what you answered, turns on the questions those parts imply ("Saves what people create" for a database), and keeps every part those answers need, but nothing filled, empty. StackWise doesn't pick a service for a project that already chose its own. Whether the services work together is still the rules' call, the moment the plan exists.

## Adding a clue

Add a line to `data/repo-signals.json`: `option` (or `unlisted` plus `slot`) and one of `package` (with `ecosystem: "pypi"` for Python), `file` (a path pattern: a name matches at any depth, `*` is one name part, a trailing `/` is a folder), `text` with `pattern` (a regular expression matched line by line), or `env` (a regular expression for the name). `with` and `near` narrow a package clue to manifests that also list another package or sit next to a file. `pnpm check:data` checks every clue names a real option that can fill its part.

## How well it works

`pnpm eval:repo-import` shallow-clones the public repos in `evals/repo-import/cases.json` at their pinned commits, runs the same reader, and compares its picks with hand labels: per part precision (picks that match the label) and recall (labeled parts picked correctly), and the share of labeled parts named correctly. A wrong pick counts against both. The labels were drafted by Claude from each repo's README and code and are marked `"reviewed": false` until Michael checks them, so every number is provisional. The last run is in [evals/repo-import/RESULTS.md](../evals/repo-import/RESULTS.md).

What that run shows: frameworks, login, payments and email come out well; hosting is the weak part, because most starters say where they deploy only in the README (a "Deploy with Vercel" button) and StackWise reads files, not prose. A Postgres it can't place (plain `pg` or a Prisma `postgresql` provider) stays empty by design.

## Code

- `src/engine/repoplan.ts`: pure. The clue schema, the parsers (package.json lines, Python manifests, env names), matching, confidence, questions, and the plan.
- `src/project/readrepo.ts`: node. Walks the folder within its limits and collects the reading.
- `src/mcp/repoaccess.ts`: node. The folder rules, the README description, and writing the plan file; `importFolder` is shared by `read_repo` and `/api/repo`.
- `src/app/projects/ImportDialog.tsx`: the dialog on the Projects page.
- `scripts/eval-repo-import.ts` and `scripts/repo-import-core.ts`: the eval and its scoring.
