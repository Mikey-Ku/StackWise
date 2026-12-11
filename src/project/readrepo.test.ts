import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repoSignalsSchema } from "@/engine/repoplan";
import { listFiles, readRepo } from "./readrepo";

const signals = repoSignalsSchema.parse({
  signals: [
    { option: "fw-server", package: "serverkit" },
    { option: "db-file", text: "*.prisma", pattern: "sqlite" },
  ],
});

let root: string;

function write(file: string, text: string) {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "stackwise-readrepo-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("reading a project folder", () => {
  it("lists workspaces' manifests, config files and env names, and skips dependency and build folders", () => {
    write("package.json", JSON.stringify({ workspaces: ["apps/*"], devDependencies: { turbo: "2" } }, null, 2));
    write("apps/web/package.json", JSON.stringify({ dependencies: { serverkit: "1" } }, null, 2));
    write("apps/web/prisma/schema.prisma", 'datasource db {\n  provider = "sqlite"\n}\n');
    write("apps/web/.env.example", "# copy to .env.local\nACME_KEY=put-yours-here\n");
    write("node_modules/stripe/package.json", JSON.stringify({ dependencies: { stripe: "1" } }));
    write(".next/server/vercel.json", "{}");
    write(".github/workflows/deploy.yml", "on: push");
    write(".idea/workspace.xml", "<x/>");
    write("api/requirements.txt", "fastapi\n");

    const reading = readRepo(root, signals);
    expect(reading.files.some((f) => f.startsWith("node_modules") || f.startsWith(".next") || f.startsWith(".idea"))).toBe(false);
    expect(reading.files).toContain(".github/workflows/deploy.yml");
    expect(reading.manifests.map((m) => [m.file, m.ecosystem, m.deps.map((d) => d.name)])).toEqual([
      ["api/requirements.txt", "pypi", ["fastapi"]],
      ["apps/web/package.json", "npm", ["serverkit"]],
      ["package.json", "npm", ["turbo"]],
    ]);
    expect(reading.texts.map((t) => t.file)).toEqual(["apps/web/prisma/schema.prisma"]);
    expect(reading.env).toEqual([{ file: "apps/web/.env.example", name: "ACME_KEY", line: 2 }]);
    expect(reading.truncated).toBe(false);
  });

  it("never opens env files that hold values, and keeps no value from the ones it reads", () => {
    write(".env", "SECRET_ONE=value-one\n");
    write(".env.local", "SECRET_TWO=value-two\n");
    write(".env.production", "SECRET_THREE=value-three\n");
    write(".env.example", "PUBLIC_NAME=value-four\n");
    const reading = readRepo(root, repoSignalsSchema.parse({ signals: [{ option: "x", text: ".env*", pattern: "." }] }));
    expect(reading.env.map((e) => e.name)).toEqual(["PUBLIC_NAME"]);
    expect(JSON.stringify(reading)).not.toMatch(/value-(one|two|three|four)/);
  });

  it("doesn't follow symlinks, skips big files, and stops at its limits", () => {
    write("big/package.json", JSON.stringify({ dependencies: { serverkit: "1" }, padding: "x".repeat(2000) }));
    fs.symlinkSync(os.homedir(), path.join(root, "home-link"));
    for (let i = 0; i < 5; i++) write(`many/file-${i}.txt`, "x");
    const reading = readRepo(root, signals, { maxFiles: 100, maxDepth: 8, maxBytes: 1000 });
    expect(reading.files.some((f) => f.startsWith("home-link"))).toBe(false);
    expect(reading.manifests).toEqual([]);
    expect(listFiles(root, { maxFiles: 3, maxDepth: 8, maxBytes: 1000 })).toMatchObject({ truncated: true });
    expect(listFiles(root, { maxFiles: 3, maxDepth: 8, maxBytes: 1000 }).files).toHaveLength(3);
    write("a/b/c/deep.json", "{}");
    expect(listFiles(root, { maxFiles: 100, maxDepth: 1, maxBytes: 1000 }).files).not.toContain("a/b/c/deep.json");
  });
});
