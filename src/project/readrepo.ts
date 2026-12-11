import fs from "node:fs";
import path from "node:path";
import { envNamesIn, isExampleEnvFile, npmDeps, pathPattern, pypiDeps, wantedTexts, type RepoReading, type RepoSignals } from "@/engine/repoplan";

/**
 * Node-only. Collects what a project folder says about itself for repoplan.ts: file paths, the
 * packages its manifests list, a few small config files, and the variable NAMES in its example env
 * files. It never follows a symlink, never goes into dependency or build folders, reads only small
 * files, and never opens `.env`, `.env.local` or any other file that holds values.
 */

/** Folders that hold dependencies, builds or caches: nothing in them says what the project uses. */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".vercel",
  ".netlify",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  "Pods",
  ".stackwise",
]);
/** Hidden folders that do say something: CI workflows and DigitalOcean's app spec. */
const HIDDEN_OK = new Set([".github", ".do"]);

export interface ReadLimits {
  /** Most files listed before the reader stops. */
  maxFiles: number;
  /** How many folders deep it looks. */
  maxDepth: number;
  /** Biggest manifest, config or env example file it reads, in bytes. */
  maxBytes: number;
}
export const DEFAULT_LIMITS: ReadLimits = { maxFiles: 20_000, maxDepth: 8, maxBytes: 256 * 1024 };

function readSmall(file: string, maxBytes: number): string | null {
  try {
    const stat = fs.lstatSync(/* turbopackIgnore: true */ file);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
  } catch {
    return null;
  }
}

/** Every file's path under `root`, relative and with `/`, within the limits. */
export function listFiles(root: string, limits: ReadLimits = DEFAULT_LIMITS): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  let truncated = false;
  const walk = (dir: string, rel: string, depth: number) => {
    if (truncated) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || (entry.name.startsWith(".") && !HIDDEN_OK.has(entry.name))) continue;
        if (depth < limits.maxDepth) walk(path.join(dir, entry.name), relPath, depth + 1);
      } else if (entry.isFile()) {
        if (files.length >= limits.maxFiles) {
          truncated = true;
          return;
        }
        files.push(relPath);
      }
    }
  };
  walk(root, "", 0);
  return { files, truncated };
}

/** Reads a project folder for `readProposal`. */
export function readRepo(root: string, signals: RepoSignals, limits: ReadLimits = DEFAULT_LIMITS): RepoReading {
  const { files, truncated } = listFiles(root, limits);
  const textPatterns = wantedTexts(signals).map(pathPattern);
  const reading: RepoReading = { files, manifests: [], texts: [], env: [], truncated };
  for (const file of files) {
    const name = file.slice(file.lastIndexOf("/") + 1);
    const full = path.join(root, file);
    if (name === "package.json") {
      const text = readSmall(full, limits.maxBytes);
      const deps = text === null ? null : npmDeps(text);
      if (deps) reading.manifests.push({ file, ecosystem: "npm", deps });
    } else if (/^requirements[^/]*\.txt$/.test(name) || name === "pyproject.toml") {
      const text = readSmall(full, limits.maxBytes);
      if (text !== null) reading.manifests.push({ file, ecosystem: "pypi", deps: pypiDeps(name, text) });
    }
    if (isExampleEnvFile(name)) {
      // Only the names leave this block; the text (and any value in it) is dropped here.
      const text = readSmall(full, limits.maxBytes);
      if (text !== null) for (const { name: envName, line } of envNamesIn(text)) reading.env.push({ file, name: envName, line });
    }
    if (textPatterns.some((re) => re.test(file)) && !name.startsWith(".env")) {
      const text = readSmall(full, limits.maxBytes);
      if (text !== null) reading.texts.push({ file, text });
    }
  }
  return reading;
}
