import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { indexCatalog } from "./evaluate";
import { packageIndex } from "./guard";
import { checkCatalog, pairCoverage, unverifiedPairs } from "./integrity";
import { loadCatalog } from "./load";
import { recommend } from "./score";

/** These run against the real /data. They are the checks a pull request to the data must pass. */

const catalog = loadCatalog(path.join(__dirname, "..", "..", "data"));

describe("data", () => {
  it("passes every cross-file check", () => {
    expect(checkCatalog(catalog)).toEqual([]);
  });

  it("gives every pair of fully researched options a real verdict", () => {
    expect(unverifiedPairs(catalog)).toEqual([]);
  });

  it("walks real combinations, so the check above can't pass by checking nothing", () => {
    const { checked, gaps } = pairCoverage(catalog);
    expect(gaps).toEqual(unverifiedPairs(catalog));
    expect(checked).toBeGreaterThan(catalog.capabilityRules.length);
  });

  it("offers at least one fully researched option for every slot", () => {
    for (const slot of catalog.slots) {
      expect(catalog.options.some((o) => o.coverage === "full" && o.slots.includes(slot.id)), slot.id).toBe(true);
    }
  });

  it("recommends a plan with nothing blocked for a typical app, quickly", () => {
    const index = indexCatalog(catalog);
    const answers = Object.fromEntries(catalog.needs.map((n) => [n.id, "yes" as const]));
    const started = performance.now();
    const rec = recommend(index, { answers, size: "up_to_1000", priority: "spend_zero" });
    const elapsed = performance.now() - started;
    expect(rec.results.filter((r) => r.level === "blocked")).toEqual([]);
    // Background jobs and the phone app are optional parts; every needed part gets filled.
    expect(Object.values(rec.selection).filter(Boolean).length).toBe(rec.needed.length);
    expect(rec.needed).not.toContain("jobs");
    expect(elapsed).toBeLessThan(1500);
  });

  it("gives a plain web app Next.js: frameworks tie on every score, and tie_order breaks the tie", () => {
    const index = indexCatalog(catalog);
    const rec = recommend(index, { answers: { saves_data: "yes", login: "yes" }, size: "up_to_100", priority: "spend_zero" });
    expect(rec.selection.framework).toBe("nextjs");
  });

  it("has no built-in favorite: every part is picked by the rules unless the person or planning.json's starting_picks says otherwise", () => {
    expect(catalog.planning.starting_picks).toEqual({});
    expect(indexCatalog(catalog).optionsById.get("anthropic")?.name).toBe("Claude API");
  });

  it("has a logo file on disk for every option", () => {
    const missing = catalog.options.filter((o) => !fs.existsSync(path.join(__dirname, "..", "..", "public", "logos", catalog.logos[o.id]?.file ?? "none")));
    expect(missing.map((o) => o.id)).toEqual([]);
  });

  it("has teaching content for every part and every term it uses", () => {
    for (const slot of catalog.slots) expect(catalog.learn.slots[slot.id], slot.id).toBeDefined();
    expect(Object.keys(catalog.learn.terms).length).toBeGreaterThanOrEqual(30);
  });

  it("gives every part 2 to 4 further-reading links, all over https", () => {
    for (const slot of catalog.slots) {
      const links = catalog.learn.slots[slot.id]?.read_more ?? [];
      expect(links.length, slot.id).toBeGreaterThanOrEqual(2);
      expect(links.length, slot.id).toBeLessThanOrEqual(4);
    }
    const all = [
      ...(catalog.learn.start_here?.read_more ?? []),
      ...Object.values(catalog.learn.slots).flatMap((entry) => entry?.read_more ?? []),
      ...Object.values(catalog.learn.terms).flatMap((term) => term.read_more),
    ];
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((link) => !link.url.startsWith("https://")).map((link) => link.url)).toEqual([]);
  });

  it("names the packages the install guard watches, from the setup steps", () => {
    const byPackage = packageIndex(indexCatalog(catalog));
    expect(byPackage.size).toBeGreaterThan(20);
    expect(byPackage.get("@supabase/supabase-js")?.length).toBeGreaterThan(1);
    expect(byPackage.get("stripe")?.map((o) => o.id)).toContain("stripe");
    for (const name of byPackage.keys()) expect(name, name).toMatch(/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/);
  });

  it("has clues for reading existing projects, and eval labels that name real options in the right part", () => {
    expect(catalog.repoSignals?.signals.length).toBeGreaterThan(100);
    const index = indexCatalog(catalog);
    const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "evals", "repo-import", "cases.json"), "utf8")) as { id: string; labels: Record<string, string> }[];
    const bad = cases.flatMap((c) => Object.entries(c.labels).filter(([slot, id]) => !index.optionsById.get(id)?.slots.includes(slot as never)).map(([slot, id]) => `${c.id} ${slot}=${id}`));
    expect(bad).toEqual([]);
  });
});
