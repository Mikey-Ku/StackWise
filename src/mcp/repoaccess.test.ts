import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fixtureIndex } from "@/engine/test-fixtures";
import { PLAN_FILE } from "@/engine/names";
import { readRepo } from "@/project/readrepo";
import { createRegistry, projectPlanFileSchema, type Registry } from "./registry";
import { importFolder, realRepoAccess, type RepoAccess } from "./repoaccess";
import { createStackWiseServer } from "./server";

const index = fixtureIndex();

let home: string;
let project: string;
let registry: Registry;

/** The real reader and writer, minus the home-folder rule (the test folder lives in the temp folder). */
const access: RepoAccess = {
  read(folder, signals) {
    if (!fs.existsSync(folder)) return { error: "That folder doesn't exist." };
    return { dir: folder, name: path.basename(folder), description: "A shop.", reading: readRepo(folder, signals), hasPlan: fs.existsSync(path.join(folder, PLAN_FILE)) };
  },
  writePlanFile: realRepoAccess("/opt/stackwise").writePlanFile,
};

function write(file: string, text: string) {
  const full = path.join(project, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-repo-home-"));
  project = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-repo-project-"));
  registry = createRegistry(home);
  write("package.json", JSON.stringify({ dependencies: { serverkit: "1", payco: "1", "acme-sdk": "1" } }, null, 2));
  write("cloudco.json", "{}");
  write("boxco.toml", "");
  write(".env.example", "ACME_URL=postgres://user:hunter2@db\n");
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

describe("importing a project folder", () => {
  it("proposes without writing anything unless asked", () => {
    const result = importFolder(index, access, registry, { folder: project, by: "browser" });
    if ("error" in result) throw new Error(result.error);
    expect(result.written).toBeUndefined();
    expect(result.proposal.slots.find((s) => s.slot === "payments")).toMatchObject({ status: "found", option: "pay-card" });
    expect(fs.existsSync(path.join(project, PLAN_FILE))).toBe(false);
    expect(registry.list()).toEqual([]);
  });

  it("writes the plan file and saves the plan when asked, then refuses a second time", () => {
    const result = importFolder(index, access, registry, { folder: project, by: "browser", write: true, choices: { hosting: "host-server" } });
    if ("error" in result) throw new Error(result.error);
    const file = projectPlanFileSchema.parse(JSON.parse(fs.readFileSync(path.join(project, PLAN_FILE), "utf8")));
    expect(file.id).toBe(result.written!.planId);
    expect(file.plan.pinned).toMatchObject({ framework: "fw-server", hosting: "host-server", payments: "pay-card", database: "db-hosted" });
    expect(registry.read(file.id)?.activity.at(-1)).toMatchObject({ tool: "read_repo" });
    expect(JSON.stringify(file)).not.toContain("hunter2");

    const again = importFolder(index, access, registry, { folder: project, by: "browser", write: true });
    expect(again).toMatchObject({ error: expect.stringContaining("already has") });
  });

  it("refuses an answer that can't fill the part, and leaves nothing behind", () => {
    expect(importFolder(index, access, registry, { folder: project, by: "browser", write: true, choices: { hosting: "pay-card" } })).toMatchObject({ error: expect.stringContaining("can't fill hosting") });
    expect(fs.existsSync(path.join(project, PLAN_FILE))).toBe(false);
    expect(registry.list()).toEqual([]);
  });

  it("keeps the home-folder rule for real folders", () => {
    expect(realRepoAccess("/opt/stackwise").read("/etc", index.catalog.repoSignals!)).toHaveProperty("error");
  });
});

describe("read_repo over MCP", () => {
  let client: Client;

  async function connect(projectDir?: string) {
    const server = createStackWiseServer({ index: () => index, registry, planId: () => null, stackwiseRoot: "/opt/stackwise", where: "app", repo: access, projectDir });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test", version: "1.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  }
  afterEach(async () => {
    await client?.close();
  });
  async function call(args: Record<string, unknown>) {
    const result = await client.callTool({ name: "read_repo", arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    return { isError: Boolean(result.isError), text, data: result.isError ? null : JSON.parse(text) };
  }

  it("returns found parts with evidence, questions and what it couldn't find, and writes only when asked", async () => {
    await connect(project);
    const read = await call({});
    expect(read.data.found).toContainEqual({ part: "payments", option: "pay-card", name: "pay-card", confidence: "high", evidence: ['package "payco" in package.json:4'] });
    expect(read.data.questions.find((q: { part: string }) => q.part === "hosting").candidates.map((c: { option: string }) => c.option).sort()).toEqual(["host-server", "host-serverless"]);
    expect(read.data.not_found).toContain("email");
    expect(read.data.next).toMatch(/Nothing was written/);
    expect(fs.existsSync(path.join(project, PLAN_FILE))).toBe(false);

    const written = await call({ write: true, parts: { hosting: "host-serverless" }, note: "Read the shop's repo." });
    expect(written.data.plan_id).toBeTruthy();
    expect(written.data.plan).toBeTruthy();
    expect(registry.read(written.data.plan_id)?.plan.pinned.hosting).toBe("host-serverless");
    expect(fs.existsSync(path.join(project, PLAN_FILE))).toBe(true);
  });

  it("needs a folder when it doesn't know the project's", async () => {
    await connect();
    expect((await call({})).text).toMatch(/Which folder/);
    expect((await call({ folder: path.join(project, "nope") })).text).toMatch(/doesn't exist/);
  });
});
