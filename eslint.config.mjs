import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // electron/ is the Mac app's main process: CommonJS by design, run by Electron rather than built by Next.
  // plugin/server/stackwise.mjs is built by `pnpm build:plugin` from src/.
  globalIgnores([".next/**", "out/**", "build/**", "release/**", "electron/**", "plugin/server/**", "next-env.d.ts"]),
]);
