// Profiling only: records Vitest's own per-file timings (setup, collect, prepare, environment, tests) and, when the
// run collects them, the slowest imports of each file. Written to $SETUP_PROFILE_OUT/diagnostics.json at run end.
// Observation only: it never changes a result.
import fs from "node:fs";
import path from "node:path";
import type { Reporter, TestModule } from "vitest/node";

type Row = {
  file: string; project: string; state: string;
  setupMs: number; collectMs: number; prepareMs: number; environmentMs: number; testsMs: number;
  imports: Array<{ module: string; selfMs: number; totalMs: number; external: boolean }>;
};

export default class DiagnosticsReporter implements Reporter {
  private readonly rows: Row[] = [];

  onTestModuleEnd(testModule: TestModule): void {
    try {
      const d = testModule.diagnostic();
      const imports = Object.entries(d.importDurations ?? {})
        .map(([module, t]) => ({
          module: path.relative(process.cwd(), module), selfMs: t.selfTime, totalMs: t.totalTime, external: Boolean(t.external),
        }))
        .sort((a, b) => b.totalMs - a.totalMs)
        .slice(0, 25);
      this.rows.push({
        file: path.relative(process.cwd(), testModule.moduleId), project: testModule.project.name, state: testModule.state(),
        setupMs: d.setupDuration, collectMs: d.collectDuration, prepareMs: d.prepareDuration,
        environmentMs: d.environmentSetupDuration, testsMs: d.duration, imports,
      });
    } catch (error) {
      process.stdout.write(`[setup-profile] diagnostic unavailable: ${String(error).slice(0, 160)}\n`);
    }
  }

  onTestRunEnd(): void {
    const out = process.env["SETUP_PROFILE_OUT"];
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "diagnostics.json"), JSON.stringify(this.rows));
  }
}
