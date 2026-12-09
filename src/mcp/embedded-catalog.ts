import path from "node:path";
import { readRawCatalog, type RawCatalog } from "@/engine/load";

/**
 * The catalog the standalone server runs on. From source it's read from /data; `pnpm build:plugin`
 * swaps this module for the catalog itself, so the bundle carries it and needs no data folder.
 */
export function rawCatalog(): RawCatalog {
  return readRawCatalog(path.join(process.cwd(), "data"));
}
