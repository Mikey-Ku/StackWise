import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { repoSignalsSchema } from "./repoplan";
import {
  capabilityRuleSchema,
  factDefSchema,
  learnSchema,
  logoSchema,
  type Logo,
  needSchema,
  optionSchema,
  planningSchema,
  productRuleSchema,
  slotDefSchema,
  type Catalog,
  type Learn,
} from "./schema";

/** Node-only: reads /data from disk. Never import this from a client component. */

export class CatalogError extends Error {}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new CatalogError(`${file}: ${(error as Error).message}`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new CatalogError(`data/${label} is invalid:\n${issues}`);
  }
  return result.data;
}

/** Teaching content is optional at load time; the data checks report it if it's missing. */
export const EMPTY_LEARN = { slots: {}, terms: {} } as unknown as Learn;

/** How light a #rrggbb color looks, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** An SVG whose every fill is a near-black color: drawn in the text color instead, so it shows in dark mode. */
export function isDarkMark(svg: string): boolean {
  const fills = [...svg.matchAll(/fill="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1]);
  return fills.length > 0 && fills.every((fill) => luminance(fill) < 0.05);
}

function markDarkLogos(logos: Record<string, Logo>, logoDir: string): Record<string, Logo> {
  for (const logo of Object.values(logos)) {
    if (!logo.file?.endsWith(".svg")) continue;
    try {
      if (isDarkMark(fs.readFileSync(path.join(logoDir, logo.file), "utf8"))) logo.dark = true;
    } catch {
      // A missing file shows the letter instead.
    }
  }
  return logos;
}

/** The catalog's files as parsed JSON, before validation: what `readRawCatalog` reads and a bundle embeds. */
export interface RawCatalog {
  learn?: unknown;
  logos?: unknown;
  /** data/repo-signals.json: the clues for reading an existing project (repoplan.ts). */
  repoSignals?: unknown;
  slots: unknown;
  facts: unknown;
  needs: unknown;
  planning: unknown;
  capabilityRules: unknown;
  productRules: unknown;
  /** Option files by file name, in name order. */
  options: Record<string, unknown>;
}

/** Reads /data into a `RawCatalog` without validating it. */
export function readRawCatalog(dataDir = path.join(process.cwd(), "data")): RawCatalog {
  const file = (name: string) => readJson(path.join(dataDir, name));
  const optionDir = path.join(dataDir, "options");
  const learnPath = path.join(dataDir, "learn.json");
  const logosPath = path.join(dataDir, "logos.json");
  const signalsPath = path.join(dataDir, "repo-signals.json");
  return {
    learn: fs.existsSync(learnPath) ? readJson(learnPath) : undefined,
    logos: fs.existsSync(logosPath) ? readJson(logosPath) : undefined,
    repoSignals: fs.existsSync(signalsPath) ? readJson(signalsPath) : undefined,
    slots: file("slots.json"),
    facts: file("facts.json"),
    needs: file("needs.json"),
    planning: file("planning.json"),
    capabilityRules: file("rules/capability.json"),
    productRules: file("rules/product.json"),
    options: Object.fromEntries(
      fs
        .readdirSync(optionDir)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => [name, readJson(path.join(optionDir, name))]),
    ),
  };
}

/** Validates a `RawCatalog`. `logoDir`, when given, is where the logo files are, to mark dark marks. */
export function parseCatalog(raw: RawCatalog, logoDir?: string): Catalog {
  const logos = raw.logos === undefined ? {} : parse(z.record(z.string(), logoSchema), raw.logos, "logos.json");
  return {
    learn: raw.learn === undefined ? EMPTY_LEARN : parse(learnSchema, raw.learn, "learn.json"),
    logos: logoDir ? markDarkLogos(logos, logoDir) : logos,
    ...(raw.repoSignals === undefined ? {} : { repoSignals: parse(repoSignalsSchema, raw.repoSignals, "repo-signals.json") }),
    slots: parse(z.array(slotDefSchema), raw.slots, "slots.json"),
    facts: parse(z.record(z.string(), factDefSchema), raw.facts, "facts.json"),
    needs: parse(z.array(needSchema), raw.needs, "needs.json"),
    planning: parse(planningSchema, raw.planning, "planning.json"),
    capabilityRules: parse(z.array(capabilityRuleSchema), raw.capabilityRules, "rules/capability.json"),
    productRules: parse(z.array(productRuleSchema), raw.productRules, "rules/product.json"),
    options: Object.keys(raw.options)
      .sort()
      .map((name) => parse(optionSchema, raw.options[name], `options/${name}`)),
  };
}

export function loadCatalog(dataDir = path.join(process.cwd(), "data")): Catalog {
  return parseCatalog(readRawCatalog(dataDir), path.join(dataDir, "..", "public", "logos"));
}
