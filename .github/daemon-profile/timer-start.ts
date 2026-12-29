// Profiling only, copied into the tested checkout by daemon-profile.yml and never part of the tested revision.
// It runs as the first setup file, before the daemon suite's own setup, and timer-end.ts runs as the last, so the
// span between them is the per-file cost of that setup. Child processes started inside the span are timed by
// command, which separates the tmux and ps probes from imports and file writes.
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";

type Call = { command: string; ms: number };
type State = { active: boolean; start: number; calls: Call[]; filesInWorker: number };

// Kept on `process`, which outlives each test file's module registry, so the wrapper is installed once per worker
// and the count of files a worker has run survives between files.
const key = Symbol.for("openrig.setup-profile");
const holder = process as unknown as Record<symbol, State | undefined>;
const state: State = holder[key] ??= (() => {
  const created: State = { active: false, start: 0, calls: [], filesInWorker: 0 };
  // A command is named by its program and first argument (tmux -V, ps -A, tmux -S): the later arguments are
  // per-run paths.
  const label = (file: unknown, args: unknown): string => {
    const first = Array.isArray(args) && typeof args[0] === "string" ? ` ${args[0]}` : "";
    return `${String(file).split("/").pop()}${first}`;
  };
  const wrap = <F extends (...a: never[]) => unknown>(original: F, name: (...a: Parameters<F>) => string): F =>
    function (this: unknown, ...a: Parameters<F>) {
      if (!created.active) return original.apply(this, a);
      const at = performance.now();
      try { return original.apply(this, a); }
      finally { created.calls.push({ command: name(...a), ms: performance.now() - at }); }
    } as F;
  cp.spawnSync = wrap(cp.spawnSync, (file, args) => label(file, args));
  cp.execFileSync = wrap(cp.execFileSync, (file, args) => label(file, args));
  cp.execSync = wrap(cp.execSync, (command) => `sh ${String(command).split(" ")[0]}`);
  // ESM named imports of node:child_process (the suite's setup uses them) read the patched functions only after this.
  syncBuiltinESMExports();
  return created;
})();

state.active = true;
state.calls = [];
state.filesInWorker += 1;
state.start = performance.now();
