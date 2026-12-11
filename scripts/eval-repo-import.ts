import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { indexCatalog } from "@/engine/evaluate";
import { loadCatalog } from "@/engine/load";
import { readProposal } from "@/engine/repoplan";
import { readRepo } from "@/project/readrepo";
import { formatRepoScore, repoCasesSchema, scoreRepoCases, type CaseRun } from "./repo-import-core";

/**
 * The repo import eval: shallow-clones each case's public repo at its pinned commit, runs the same
 * reader and matcher as read_repo, and compares the picks with the hand labels. Git over the
 * network, no API key, nothing paid.
 *
 *   pnpm eval:repo-import                      prints the report
 *   pnpm eval:repo-import -- --write           also writes evals/repo-import/RESULTS.md
 *   pnpm eval:repo-import -- --cache <dir>     keeps the clones in <dir> for the next run
 *   pnpm eval:repo-import -- --only <id,id>    runs some cases
 */

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? null : (args[at + 1] ?? "");
};
const root = path.join(__dirname, "..");
const casesFile = path.join(root, "evals", "repo-import", "cases.json");
const cases = repoCasesSchema.parse(JSON.parse(fs.readFileSync(casesFile, "utf8")));
const only = flag("--only")?.split(",");
const chosen = only ? cases.filter((c) => only.includes(c.id)) : cases;

const catalog = loadCatalog(path.join(root, "data"));
const index = indexCatalog(catalog);
const signals = catalog.repoSignals;
if (!signals) throw new Error("data/repo-signals.json is missing.");

const cacheDir = flag("--cache");
const workDir = cacheDir ? path.resolve(cacheDir) : fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-repo-eval-"));
fs.mkdirSync(workDir, { recursive: true });

function checkout(repo: string, commit: string): string {
  const dir = path.join(workDir, `${repo.replace("/", "__")}-${commit.slice(0, 12)}`);
  if (fs.existsSync(path.join(dir, ".git"))) return dir;
  fs.mkdirSync(dir, { recursive: true });
  const git = (...gitArgs: string[]) => execFileSync("git", gitArgs, { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  git("init", "-q");
  git("fetch", "-q", "--depth", "1", `https://github.com/${repo}.git`, commit);
  git("-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD");
  return dir;
}

const runs: CaseRun[] = [];
const perCase: string[] = [];
try {
  for (const c of chosen) {
    process.stderr.write(`${c.id}: cloning ${c.repo}@${c.commit.slice(0, 7)}\n`);
    const dir = checkout(c.repo, c.commit);
    const proposal = readProposal(index, signals, readRepo(dir, signals));
    const picks = Object.fromEntries(proposal.slots.filter((s) => s.status === "found").map((s) => [s.slot, s.option!]));
    const questions = proposal.slots.filter((s) => s.status === "question").map((s) => s.slot);
    runs.push({ id: c.id, picks, questions });
    perCase.push(`  ${c.id}: picked ${Object.entries(picks).map(([s, o]) => `${s}=${o}`).join(", ") || "nothing"}${questions.length ? `; asked about ${questions.join(", ")}` : ""}`);
  }
} finally {
  if (!cacheDir) fs.rmSync(workDir, { recursive: true, force: true });
}

const report = [formatRepoScore(scoreRepoCases(chosen, runs)), "", "What it picked, case by case:", ...perCase].join("\n");
console.log(report);

if (args.includes("--write")) {
  const commits = chosen.map((c) => `- ${c.id}: ${c.repo} at ${c.commit}`).join("\n");
  const file = path.join(root, "evals", "repo-import", "RESULTS.md");
  fs.writeFileSync(
    file,
    `# Repo import eval: results\n\nWritten by \`pnpm eval:repo-import -- --write\` on ${new Date().toISOString().slice(0, 10)}. Every number below is the script's output, unedited.\n\n\`\`\`\n${report}\n\`\`\`\n\nRepos and commits:\n\n${commits}\n`,
  );
  process.stderr.write(`Wrote ${path.relative(root, file)}\n`);
}
