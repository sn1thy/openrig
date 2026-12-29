// Profiling only: the tested revision's own daemon config with the timing setup files placed around its setup files
// and Vitest's per-import timing turned on. Copied beside packages/daemon/vitest.config.ts by daemon-profile.yml when
// a run asks for setup timing; a plain run uses the revision's config unchanged.
import base from "./vitest.config";

if (typeof base !== "object" || base === null || typeof base.test !== "object") {
  throw new Error("daemon-profile: this revision's vitest.config.ts does not export a plain config object");
}
const test = base.test;
const setupFiles = Array.isArray(test.setupFiles) ? test.setupFiles : test.setupFiles ? [test.setupFiles] : [];

export default {
  ...base,
  test: {
    ...test,
    setupFiles: ["./.setup-profile/timer-start.ts", ...setupFiles, "./.setup-profile/timer-end.ts"],
    experimental: { ...test.experimental, importDurations: { limit: 200 } },
  },
};
