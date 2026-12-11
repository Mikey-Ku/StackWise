import { describe, expect, it } from "vitest";
import { recommend } from "./score";
import { planInput } from "./planops";
import {
  checkRepoSignals,
  envNamesIn,
  isExampleEnvFile,
  npmDeps,
  pathPattern,
  planFromProposal,
  proposalLines,
  pypiDeps,
  readProposal,
  RepoPlanError,
  repoSignalsSchema,
  type RepoReading,
} from "./repoplan";
import { fixtureIndex, fixtureRepoSignals } from "./test-fixtures";

const index = fixtureIndex();

const signals = fixtureRepoSignals;

/** A fake folder: file paths, package.json contents by path, other text files, and env example files. */
function folder(tree: { files?: string[]; packages?: Record<string, string[]>; texts?: Record<string, string>; env?: Record<string, string>; pypi?: Record<string, string> }): RepoReading {
  const packageFiles = Object.keys(tree.packages ?? {});
  return {
    files: [...(tree.files ?? []), ...packageFiles, ...Object.keys(tree.texts ?? {}), ...Object.keys(tree.env ?? {})],
    manifests: [
      ...Object.entries(tree.packages ?? {}).map(([file, names]) => ({ file, ecosystem: "npm" as const, deps: npmDeps(JSON.stringify({ dependencies: Object.fromEntries(names.map((n) => [n, "1.0.0"])) }, null, 2))! })),
      ...Object.entries(tree.pypi ?? {}).map(([file, text]) => ({ file, ecosystem: "pypi" as const, deps: pypiDeps(file, text) })),
    ],
    texts: Object.entries(tree.texts ?? {}).map(([file, text]) => ({ file, text })),
    env: Object.entries(tree.env ?? {}).flatMap(([file, text]) => envNamesIn(text).map((e) => ({ file, ...e }))),
    truncated: false,
  };
}

const slotOf = (proposal: ReturnType<typeof readProposal>, slot: string) => proposal.slots.find((s) => s.slot === slot)!;

describe("reading a project into a plan", () => {
  it("names the option for each part with the file and line it came from, and leaves the rest not found", () => {
    const proposal = readProposal(index, signals, folder({ packages: { "package.json": ["serverkit", "payco"] }, files: ["cloudco.json"] }));
    const framework = slotOf(proposal, "framework");
    expect(framework).toMatchObject({ status: "found", option: "fw-server", confidence: "high" });
    expect(framework.candidates[0].clues[0]).toEqual({ file: "package.json", line: 3, what: 'package "serverkit"', strength: "strong" });
    expect(slotOf(proposal, "hosting")).toMatchObject({ status: "found", option: "host-serverless" });
    expect(slotOf(proposal, "hosting").candidates[0].clues[0]).toMatchObject({ file: "cloudco.json", what: "file" });
    expect(slotOf(proposal, "payments")).toMatchObject({ status: "found", option: "pay-card" });
    expect(slotOf(proposal, "database")).toMatchObject({ status: "not_found", candidates: [] });
    expect(proposal.slots).toHaveLength(16);
    expect(proposalLines(proposal)).toContain("Database: not found.");
  });

  it("asks instead of picking when two options are equally supported", () => {
    const proposal = readProposal(index, signals, folder({ files: ["cloudco.json", "deploy/boxco.toml"] }));
    const hosting = slotOf(proposal, "hosting");
    expect(hosting.status).toBe("question");
    expect(hosting.option).toBeUndefined();
    expect(hosting.candidates.map((c) => c.option).sort()).toEqual(["host-server", "host-serverless"]);
    expect(hosting.question).toMatch(/host-server.*host-serverless|host-serverless.*host-server/);
    // The same goes for two payment SDKs in one project.
    expect(slotOf(readProposal(index, signals, folder({ packages: { "package.json": ["payco", "sellerco"] } })), "payments").status).toBe("question");
  });

  it("needs a strong clue or two different weak ones; one weak clue is a question, not a pick", () => {
    const one = readProposal(index, signals, folder({ packages: { "package.json": ["acme-sdk"] } }));
    expect(slotOf(one, "database")).toMatchObject({ status: "question" });
    expect(slotOf(one, "database").candidates[0]).toMatchObject({ option: "db-hosted", confidence: "low" });
    expect(slotOf(one, "database").question).toMatch(/only clue is package "acme-sdk" in package.json/);

    const two = readProposal(index, signals, folder({ packages: { "package.json": ["acme-sdk"] }, env: { ".env.example": "ACME_URL=\nACME_KEY=\n" } }));
    expect(slotOf(two, "database")).toMatchObject({ status: "found", option: "db-hosted", confidence: "medium" });
    // Two names that match the same env clue are still one clue.
    expect(slotOf(two, "login")).toMatchObject({ status: "question" });
  });

  it("drops a candidate whose every clue also points to a better-supported one", () => {
    const shared = readProposal(index, signals, folder({ packages: { "package.json": ["s3-like"] } }));
    expect(slotOf(shared, "files").status).toBe("question");
    const told = readProposal(index, signals, folder({ packages: { "package.json": ["s3-like"] }, env: { ".env.sample": "DIRECT_BUCKET=x" } }));
    expect(slotOf(told, "files")).toMatchObject({ status: "found", option: "files-direct", confidence: "medium" });
  });

  it("counts only the first framework in one manifest, but asks when two workspaces disagree", () => {
    const one = readProposal(index, signals, folder({ packages: { "package.json": ["serverkit", "bundler", "ui"] }, files: ["index.html"] }));
    expect(slotOf(one, "framework")).toMatchObject({ status: "found", option: "fw-server" });
    expect(slotOf(one, "framework").candidates).toHaveLength(1);

    const two = readProposal(index, signals, folder({ packages: { "apps/api/package.json": ["serverkit"], "apps/web/package.json": ["bundler", "ui"] }, files: ["apps/web/index.html"] }));
    expect(slotOf(two, "framework").status).toBe("question");
  });

  it("checks a clue's companions: the other package in the same manifest, the file next to it", () => {
    expect(slotOf(readProposal(index, signals, folder({ packages: { "package.json": ["bundler"] }, files: ["index.html"] })), "framework").status).toBe("not_found");
    expect(slotOf(readProposal(index, signals, folder({ packages: { "package.json": ["bundler", "ui"] } })), "framework").status).toBe("not_found");
    expect(slotOf(readProposal(index, signals, folder({ packages: { "web/package.json": ["bundler", "ui"] }, files: ["web/index.html"] })), "framework").status).toBe("found");
  });

  it("reads lines in config files and Python manifests", () => {
    const prisma = 'generator client {\n  provider = "prisma-client-js"\n}\n\ndatasource db {\n  provider = "sqlite"\n}\n';
    const proposal = readProposal(index, signals, folder({ texts: { "prisma/schema.prisma": prisma }, pypi: { "requirements.txt": "# deps\nBrainCo==2.0\n" } }));
    expect(slotOf(proposal, "database")).toMatchObject({ status: "found", option: "db-file" });
    expect(slotOf(proposal, "database").candidates[0].clues[0]).toMatchObject({ file: "prisma/schema.prisma", line: 6 });
    expect(slotOf(proposal, "ai")).toMatchObject({ status: "found", option: "ai-paid" });
    expect(slotOf(proposal, "ai").candidates[0].clues[0]).toMatchObject({ file: "requirements.txt", line: 2 });
  });

  it("names what it saw that StackWise has no option for, without picking anything", () => {
    const proposal = readProposal(index, signals, folder({ packages: { "package.json": ["authlib"] } }));
    expect(slotOf(proposal, "login")).toMatchObject({ status: "not_found", unlisted: [{ name: "Some auth library" }] });
    expect(proposalLines(proposal).find((l) => l.startsWith("Login"))).toMatch(/no StackWise option: Some auth library/);
  });
});

describe("the plan a proposal makes", () => {
  const proposal = readProposal(index, signals, folder({ packages: { "package.json": ["serverkit", "payco", "acme-sdk"] }, files: ["cloudco.json", "boxco.toml"], env: { ".env.example": "ACME_URL=" } }));

  it("pins what was found, answers the questions those parts imply, and keeps needed parts it couldn't name empty", () => {
    const plan = planFromProposal(index, proposal, { appName: "shop", description: "A shop." });
    expect(plan.pinned).toMatchObject({ framework: "fw-server", payments: "pay-card", database: "db-hosted", hosting: "" });
    expect(plan.answers).toMatchObject({ users_pay: "yes", saves_data: "yes" });
    expect(plan.answers.login).toBeUndefined();
    // StackWise doesn't fill the empty hosting part with a pick of its own.
    expect(recommend(index, planInput(plan), plan.pinned).selection.hosting).toBe("");
  });

  it("takes the person's answer to a question, and refuses an option that can't fill the part", () => {
    expect(planFromProposal(index, proposal, { appName: "shop", choices: { hosting: "host-server", payments: "" } }).pinned).toMatchObject({ hosting: "host-server" });
    expect(planFromProposal(index, proposal, { appName: "shop", choices: { payments: "" } }).answers.users_pay).toBeUndefined();
    expect(() => planFromProposal(index, proposal, { appName: "shop", choices: { hosting: "pay-card" } })).toThrow(RepoPlanError);
    expect(() => planFromProposal(index, proposal, { appName: "shop", choices: { hosting: "nope" } })).toThrow(/no option "nope"/);
  });
});

describe("the readers' pure parts", () => {
  it("matches path patterns at any depth, with * and folders", () => {
    expect(pathPattern("vercel.json").test("apps/web/vercel.json")).toBe(true);
    expect(pathPattern("vercel.json").test("not-vercel.json")).toBe(false);
    expect(pathPattern(".github/workflows/*.yml").test(".github/workflows/deploy.yml")).toBe(true);
    expect(pathPattern("supabase/migrations/").test("supabase/migrations/0001_init.sql")).toBe(true);
    expect(pathPattern("supabase/migrations/").test("supabase/migrations")).toBe(false);
  });

  it("reads env NAMES only, and only from example files", () => {
    expect(envNamesIn("# comment\nSTRIPE_SECRET_KEY=sk_live_secret\nexport A_B=1\nnot a line\n")).toEqual([
      { name: "STRIPE_SECRET_KEY", line: 2 },
      { name: "A_B", line: 3 },
    ]);
    expect(JSON.stringify(envNamesIn("KEY=sk_live_secret"))).not.toContain("secret");
    for (const name of [".env.example", ".env.local.example", ".env.sample", ".env.template", "example.env"]) expect(isExampleEnvFile(name), name).toBe(true);
    for (const name of [".env", ".env.local", ".env.production", ".env.development.local"]) expect(isExampleEnvFile(name), name).toBe(false);
  });

  it("reads Python dependencies from requirements files and pyproject tables", () => {
    expect(pypiDeps("requirements.txt", "-r base.txt\nDjango>=4.2\nsentry_sdk[django]==2\n").map((d) => d.name)).toEqual(["django", "sentry-sdk"]);
    const pyproject = '[project]\nname = "app"\ndependencies = [\n  "fastapi[standard]>=0.110",\n  "stripe",\n]\n[tool.poetry.dependencies]\npython = "^3.12"\nopenai = "^1"\n';
    expect(pypiDeps("pyproject.toml", pyproject)).toEqual([
      { name: "fastapi", line: 4 },
      { name: "stripe", line: 5 },
      { name: "openai", line: 9 },
    ]);
  });

  it("finds each dependency's line in a package.json", () => {
    expect(npmDeps('{\n  "name": "x",\n  "dependencies": {\n    "next": "16",\n    "@clerk/nextjs": "6"\n  }\n}')).toEqual([
      { name: "next", line: 4 },
      { name: "@clerk/nextjs", line: 5 },
    ]);
    expect(npmDeps("not json")).toBeNull();
  });

  it("flags clues that name an option the catalog doesn't have or a part it can't fill", () => {
    const bad = repoSignalsSchema.parse({ signals: [{ option: "nope", package: "x" }, { option: "pay-card", slot: "hosting", package: "y" }, { option: "pay-card", env: "(" }] });
    expect(checkRepoSignals(index, bad)).toHaveLength(3);
    expect(checkRepoSignals(index, signals)).toEqual([]);
    expect(() => repoSignalsSchema.parse({ signals: [{ option: "pay-card", package: "x", file: "y" }] })).toThrow();
  });
});
