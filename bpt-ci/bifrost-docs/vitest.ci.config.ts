// BPT CI: the app's own vitest config plus an alias for the platform-supplied `bifrost` module.
// bpt-ci/run-tests.sh copies this folder to apps/bifrost-docs/bpt-ci/ in a scratch copy and runs
//   npx vitest run --config bpt-ci/vitest.ci.config.ts <tests>
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeConfig } from "vitest/config";
import base from "../vitest.config.ts";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export default mergeConfig(base, {
  root: appDir,
  resolve: { alias: { bifrost: resolve(appDir, "bpt-ci/bifrost-local-stub.tsx") } },
});
