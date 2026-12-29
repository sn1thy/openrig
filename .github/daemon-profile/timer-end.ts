// Profiling only: the last setup file, closing the span timer-start.ts opened. One JSON line per test file goes to
// $SETUP_PROFILE_OUT/setup-<pid>.jsonl.
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { expect } from "vitest";

type Call = { command: string; ms: number };
type State = { active: boolean; start: number; calls: Call[]; filesInWorker: number };

const state = (process as unknown as Record<symbol, State | undefined>)[Symbol.for("openrig.setup-profile")];
const out = process.env["SETUP_PROFILE_OUT"];
if (state?.active && out) {
  const totalMs = performance.now() - state.start;
  state.active = false;
  const spawn: Record<string, { count: number; ms: number }> = {};
  for (const call of state.calls) {
    const entry = spawn[call.command] ??= { count: 0, ms: 0 };
    entry.count += 1;
    entry.ms += call.ms;
  }
  const testPath = expect.getState().testPath ?? "";
  const row = {
    file: path.relative(process.cwd(), testPath), pid: process.pid, fileInWorker: state.filesInWorker, totalMs, spawn,
  };
  fs.mkdirSync(out, { recursive: true });
  fs.appendFileSync(path.join(out, `setup-${process.pid}.jsonl`), `${JSON.stringify(row)}\n`);
}
