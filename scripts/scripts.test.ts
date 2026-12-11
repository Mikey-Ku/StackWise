import { describe, expect, it } from "vitest";
import { fixtureCatalog } from "@/engine/test-fixtures";
import { formatComparison, scoreMethod, type EvalCase } from "./eval-core";
import { htmlToText } from "./lib";
import { formatRepoScore, ratio, repoCasesSchema, scoreRepoCases, type RepoCase } from "./repo-import-core";
import { iconCandidates, readableHex, sniffImage } from "./logos";
import { applyChecks, changesMarkdown, checkPrompt, claimsBySource } from "./source-check-core";

describe("pre-fill eval scoring", () => {
  // Structural test data for the grader only. Real eval cases are Michael's to write.
  const cases: EvalCase[] = [
    { id: "a", description: "x", expected: { login: "yes", users_pay: "no", uploads: "unclear" } },
    { id: "b", description: "y", expected: { login: "no", users_pay: "yes" } },
  ];

  it("grades accuracy, yes precision and recall, and opposite answers", () => {
    const score = scoreMethod(cases, {
      a: { login: { answer: "yes", evidence: "" }, users_pay: { answer: "yes", evidence: "" } },
      b: { users_pay: { answer: "yes", evidence: "" } },
    });
    // a: login right, users_pay opposite, uploads unclear right. b: login guessed unclear (wrong), users_pay right.
    expect(score).toMatchObject({ total: 5, correct: 3, wrongDirection: 1 });
    expect(score.yesPrecision).toBeCloseTo(2 / 3);
    expect(score.yesRecall).toBe(1);
    expect(score.perNeed.login).toEqual({ total: 2, correct: 1 });
    expect(formatComparison({ keywords: score })).toContain("| Accuracy | 60.0% |");
  });
});

describe("source checker", () => {
  const catalog = fixtureCatalog();

  it("groups facts by the page they cite", () => {
    const groups = claimsBySource(catalog, { optionId: "host-server" });
    expect([...groups.keys()]).toEqual(["https://example.com/fixture"]);
    expect(groups.get("https://example.com/fixture")?.map((c) => c.key)).toContain("host-server.persistent_disk");
  });

  it("asks about each claim with its allowed values and tells the model the page is data", () => {
    const claims = claimsBySource(catalog, { optionId: "host-server" }).get("https://example.com/fixture")!;
    const prompt = checkPrompt(catalog, "https://example.com/fixture", "Page text", claims);
    expect(prompt).toContain("key: host-server.persistent_disk");
    expect(prompt).toContain("Allowed values: none, paid_addon, included.");
  });

  it("re-dates confirmed facts, updates contradicted ones back to draft, and refuses bad values", () => {
    const options = new Map(catalog.options.map((o) => [o.id, structuredClone(o)]));
    const reviewedDisk = options.get("host-server")!.facts.persistent_disk;
    Object.assign(reviewedDisk, { status: "verified", reviewed: "2026-10-01" });
    const changes = applyChecks(
      catalog,
      options,
      {
        checks: [
          { key: "host-server.background_workers", status: "supported", correct_value_json: "", evidence: "Workers are available." },
          { key: "host-server.persistent_disk", status: "contradicted", correct_value_json: '"included"', evidence: "Every service gets a disk." },
          { key: "host-server.first_paid_usd_month", status: "contradicted", correct_value_json: '"cheap"', evidence: "Starts low." },
          { key: "host-server.scheduled_jobs", status: "unclear", correct_value_json: "", evidence: "" },
        ],
      },
      "2026-12-01",
    );
    const host = options.get("host-server")!;
    expect(host.facts.background_workers.retrieved).toBe("2026-12-01");
    expect(host.facts.persistent_disk).toMatchObject({ value: "included", status: "draft", retrieved: "2026-12-01" });
    expect(host.facts.persistent_disk.reviewed).toBeUndefined();
    expect(host.facts.first_paid_usd_month.value).toBe(7);
    expect(changes.map((c) => c.kind)).toEqual(["refreshed", "updated", "needs_review", "needs_review"]);
    // The catalog itself is untouched; only the copies change.
    expect(catalog.options.find((o) => o.id === "host-server")!.facts.persistent_disk.value).toBe("paid_addon");
    const report = changesMarkdown("2026-12-01", changes, [{ url: "https://example.com/js", reason: "needs JavaScript" }]);
    expect(report).toContain("1 facts changed, 2 need a person to look, 1 confirmed and re-dated, 1 pages couldn't be read.");
  });

  it("turns an HTML page into readable text without cutting anything", () => {
    const text = htmlToText("<html><style>.a{}</style><script>x()</script><h1>Pricing</h1><p>Free: 100 GB &amp; more</p></html>");
    expect(text).toBe("Pricing\nFree: 100 GB & more");
  });
});

describe("logos", () => {
  it("prefers an apple-touch-icon, then SVG, then the largest icon, and skips icons made for dark mode", () => {
    const html = `
      <link rel="icon" href="/favicon-32.png" sizes="32x32">
      <link rel="icon" href="/white-mark.png" media="(prefers-color-scheme: dark)">
      <link href="/mark.svg" rel="icon" type="image/svg+xml">
      <link rel="apple-touch-icon" href="https://cdn.example.com/touch.png" sizes="180x180">
      <link rel="stylesheet" href="/app.css">`;
    expect(iconCandidates(html, "https://example.com/pricing")).toEqual([
      "https://cdn.example.com/touch.png",
      "https://example.com/mark.svg",
      "https://example.com/favicon-32.png",
      "https://example.com/favicon.ico",
    ]);
  });

  it("falls back to /favicon.ico once when a page declares nothing", () => {
    expect(iconCandidates("<link rel=\"icon\" href=\"/favicon.ico\">", "https://example.com")).toEqual(["https://example.com/favicon.ico"]);
  });

  it("trusts a file's first bytes over its name, so an HTML error page never becomes a logo", () => {
    const bytes = (...b: number[]) => new Uint8Array([...b, ...new Array(20).fill(0)]);
    expect(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47))).toBe("png");
    expect(sniffImage(bytes(0x00, 0x00, 0x01, 0x00))).toBe("ico");
    expect(sniffImage(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe("svg");
    expect(sniffImage(new TextEncoder().encode("<!DOCTYPE html><html><head></head></html>"))).toBeNull();
  });

  it("draws near-white brand colors in ink so they show on white cards", () => {
    expect(readableHex("FFFFFF")).toBe("15171A");
    expect(readableHex("F7DF1E")).toBe("15171A");
    expect(readableHex("635BFF")).toBe("635BFF");
  });
});

describe("repo import eval scoring", () => {
  const base = { repo: "acme/app", commit: "a".repeat(40), description: "", notes: "" };
  const cases: RepoCase[] = [
    { ...base, id: "one", labels: { framework: "nextjs", hosting: "vercel", database: "neon" }, reviewed: true },
    { ...base, id: "two", labels: { framework: "nextjs" }, reviewed: false },
  ];

  it("counts a right pick, a wrong pick (also a miss when there was a label), a miss, and a question", () => {
    const score = scoreRepoCases(cases, [
      { id: "one", picks: { framework: "nextjs", hosting: "netlify" }, questions: ["database"] },
      { id: "two", picks: { framework: "nextjs", payments: "stripe" }, questions: [] },
    ]);
    expect(score).toMatchObject({ cases: 2, unreviewed: 1, labeled: 4, askedOnLabeled: 1, overall: { right: 2, wrongPick: 2, missed: 2 } });
    expect(score.perSlot.framework).toEqual({ right: 2, wrongPick: 0, missed: 0 });
    expect(score.perSlot.hosting).toEqual({ right: 0, wrongPick: 1, missed: 1 });
    expect(score.perSlot.payments).toEqual({ right: 0, wrongPick: 1, missed: 0 });
    const text = formatRepoScore(score);
    expect(text).toMatch(/^PROVISIONAL: 1 of 2 cases/);
    expect(text).toContain("Parts named correctly: 2/4 (50.0%)");
    expect(text).toContain("one database: label neon, picked (asked)");
    expect(text).not.toContain("\u2014");
  });

  it("prints fractions, and n/a when there is nothing to divide", () => {
    expect(ratio(2, 3)).toBe("2/3 (66.7%)");
    expect(ratio(0, 0)).toBe("n/a");
  });

  it("refuses a case without a pinned commit or with an unknown part", () => {
    expect(() => repoCasesSchema.parse([{ ...base, id: "x", commit: "main", labels: {}, reviewed: false }])).toThrow();
    expect(() => repoCasesSchema.parse([{ ...base, id: "x", labels: { backend: "x" }, reviewed: false }])).toThrow();
  });
});
