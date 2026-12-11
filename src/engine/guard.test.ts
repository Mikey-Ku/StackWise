import { describe, expect, it } from "vitest";
import { dependenciesIn, guardInstall, installedPackages, liveCommands, liveReason, optionPackages, packageIndex, proseNames } from "./guard";
import { recommend } from "./score";
import type { SharedPlan } from "./share";
import type { Option, PlanInput } from "./schema";
import { fixtureIndex, fixtureOptions, input } from "./test-fixtures";

/** The fixture options, with an install step naming each one's package, the way real setup steps do. */
const packages: Record<string, string> = {
  "db-file": "npm install filedb",
  "db-hosted": "npm install @acme/db",
  "login-acme": "npm install @acme/db",
  "email-send": "Install the SDK with npm install --save mailco.",
  "scrape-lib": "npm install crawler playwright-core",
};
const options: Option[] = fixtureOptions.map((o) => (packages[o.id] ? { ...o, setup: [...o.setup, { step: packages[o.id], env: [], source: "https://example.com/install" }] } : o));
const index = fixtureIndex({ options });

function plan(answers: PlanInput["answers"], pinned: SharedPlan["pinned"] = {}): SharedPlan {
  const i = input(answers);
  return { v: 1, appName: "Fade", description: "", features: "", answers: i.answers, size: i.size, priority: i.priority, builderId: "claude-code", pinned, notes: {} };
}

describe("installedPackages", () => {
  it("reads package names from npm, pnpm, yarn and bun installs, across chains, without versions or flags", () => {
    expect(installedPackages("pnpm add stripe@17 @supabase/supabase-js@latest -D")).toEqual(["stripe", "@supabase/supabase-js"]);
    expect(installedPackages("cd web && npm i resend && yarn add zod; bun add hono")).toEqual(["resend", "zod", "hono"]);
    expect(installedPackages("npm install")).toEqual([]);
    expect(installedPackages("npm run build && pnpm test")).toEqual([]);
    expect(installedPackages("pnpm add ./local-pkg ../other")).toEqual([]);
  });
});

describe("packageIndex", () => {
  it("maps a package to every option whose setup installs it, and skips shared tools", () => {
    const byPackage = packageIndex(index);
    expect(byPackage.get("@acme/db")?.map((o) => o.id).sort()).toEqual(["db-hosted", "login-acme"]);
    expect(byPackage.get("mailco")?.map((o) => o.id)).toEqual(["email-send"]);
    expect(optionPackages(options.find((o) => o.id === "scrape-lib")!)).toEqual(["crawler"]);
  });
});

describe("guardInstall", () => {
  const saves = plan({ saves_data: "yes", login: "yes" }, { hosting: "host-serverless" });
  const stack = recommend(index, input(saves.answers), saves.pinned).selection;

  it("allows packages StackWise doesn't know and packages for services the plan already has", () => {
    expect(stack.database).toBe("db-hosted");
    expect(guardInstall(index, saves, ["left-pad"])).toEqual({ decision: "allow", checked: [] });
    expect(guardInstall(index, saves, ["@acme/db"])).toEqual({ decision: "allow", checked: ["@acme/db"] });
  });

  it("allows a service for a part the plan leaves empty when no rule blocks it", () => {
    const decision = guardInstall(index, saves, ["mailco"]);
    expect(stack.email).toBeUndefined();
    expect(decision).toEqual({ decision: "allow", checked: ["mailco"] });
  });

  it("stops a package that would quietly replace the plan's pick, and says how to change the stack", () => {
    const local = plan({ saves_data: "yes" }, { hosting: "host-server", database: "db-hosted" });
    const decision = guardInstall(index, local, ["filedb"]);
    expect(decision.decision).toBe("deny");
    if (decision.decision !== "deny") return;
    expect(decision.problems).toEqual([expect.objectContaining({ package: "filedb", option: "db-file", slot: "database", kind: "replaces", replaces: "db-hosted" })]);
    expect(decision.reason).toContain("would replace db-hosted");
    expect(decision.reason).toContain('check_stack and swap {"database":"db-file"}');
  });

  it("stops a package whose service the rules block next to the plan, with the rule and its sources", () => {
    const decision = guardInstall(index, saves, ["filedb"]);
    expect(decision.decision).toBe("deny");
    if (decision.decision !== "deny") return;
    expect(decision.problems[0]).toMatchObject({ kind: "blocked", option: "db-file", slot: "database" });
    expect(decision.problems[0].reasons.length).toBeGreaterThan(0);
    expect(decision.reason).toContain("StackWise's rules block");
    expect(decision.reason).not.toContain("—");
  });
});

describe("package.json and live commands", () => {
  it("reads every dependency field and rejects text that isn't JSON", () => {
    expect(dependenciesIn(JSON.stringify({ dependencies: { stripe: "1" }, devDependencies: { vitest: "4" }, name: "x" }))).toEqual(["stripe", "vitest"]);
    expect(dependenciesIn("not json")).toBeNull();
  });

  it("finds production deploys and remote database pushes, not previews or local runs", () => {
    expect(liveCommands("pnpm build && vercel --prod").map((c) => c.host)).toEqual(["Vercel"]);
    expect(liveCommands("npx netlify deploy --dir out --prod")[0]?.what).toBe("a production deploy");
    expect(liveCommands("supabase db push").map((c) => c.host)).toEqual(["Supabase"]);
    expect(liveCommands("fly deploy").length).toBe(1);
    expect(liveCommands("vercel deploy")).toEqual([]);
    expect(liveCommands("netlify deploy")).toEqual([]);
    expect(liveCommands("supabase start && pnpm dev")).toEqual([]);
    expect(liveReason(liveCommands("vercel --prod"))).toContain("until you say yes");
  });
});

describe("proseNames", () => {
  it("stops a package list at the first ordinary word or the sentence's end", () => {
    expect(proseNames("openai and set its base URL to https://api.fireworks.ai/inference/v1.")).toEqual(["openai"]);
    expect(proseNames("inngest and add a server route that calls serve() with your functions.")).toEqual(["inngest"]);
    expect(proseNames("@supabase/supabase-js @supabase/ssr")).toEqual(["@supabase/supabase-js", "@supabase/ssr"]);
    expect(proseNames("resend.")).toEqual(["resend"]);
  });
});
