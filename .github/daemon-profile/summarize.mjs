// Summarises one daemon-profile.yml run as Markdown (stdout) and JSON (--json <file>).
//   node summarize.mjs --results <dir> [--jobs <jobs.json>] [--json <file>]
// <dir> holds one folder per suite job (the job's uploaded artifact), each with meta.json, vitest.json,
// diagnostics.json and, for a timed run, setup-<pid>.jsonl files. <jobs.json> is the run's
// GET /repos/{owner}/{repo}/actions/runs/{id}/jobs answer.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) =>
  index % 2 === 0 ? [...pairs, [value.replace(/^--/, ""), all[index + 1]]] : pairs, []));
const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined);
const sum = (values) => values.reduce((a, b) => a + b, 0);
const quantile = (values, q) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const ms = (value) => `${Math.round(value)} ms`;
const sec = (value) => `${(value / 1000).toFixed(1)} s`;
const pct = (part, whole) => (whole > 0 ? `${((100 * part) / whole).toFixed(1)}%` : "n/a");

function testCounts(report) {
  const counts = { passed: 0, failed: 0, skipped: 0, pending: 0, todo: 0, other: 0 };
  const failedFiles = [];
  for (const file of report?.testResults ?? []) {
    if (file.status === "failed") failedFiles.push(file.name);
    for (const test of file.assertionResults ?? []) {
      counts[test.status in counts ? test.status : "other"] += 1;
    }
  }
  return { files: report?.testResults?.length ?? 0, counts, failedFiles };
}

function setupTimer(rows) {
  const commands = {};
  for (const row of rows) {
    for (const [command, entry] of Object.entries(row.spawn)) {
      const total = commands[command] ??= { count: 0, ms: 0, files: 0 };
      total.count += entry.count;
      total.ms += entry.ms;
      total.files += 1;
    }
  }
  const spawnMs = (row) => sum(Object.values(row.spawn).map((entry) => entry.ms));
  const first = rows.filter((row) => row.fileInWorker === 1);
  const later = rows.filter((row) => row.fileInWorker > 1);
  return {
    files: rows.length, workers: new Set(rows.map((row) => row.pid)).size,
    totalMs: sum(rows.map((row) => row.totalMs)), spawnMs: sum(rows.map(spawnMs)),
    medianMs: quantile(rows.map((row) => row.totalMs), 0.5), p90Ms: quantile(rows.map((row) => row.totalMs), 0.9),
    firstInWorkerMedianMs: quantile(first.map((row) => row.totalMs), 0.5),
    laterMedianMs: later.length ? quantile(later.map((row) => row.totalMs), 0.5) : undefined,
    commands,
  };
}

function diagnostics(rows) {
  const part = (key) => sum(rows.map((row) => row[key]));
  const totals = {
    setupMs: part("setupMs"), collectMs: part("collectMs"), prepareMs: part("prepareMs"),
    environmentMs: part("environmentMs"), testsMs: part("testsMs"),
  };
  const fileMs = sum(Object.values(totals));
  // Imports outside the package's own test files are the setup's and the product's modules; aggregated by module.
  const imports = {};
  for (const row of rows) {
    for (const entry of row.imports) {
      const total = imports[entry.module] ??= { files: 0, selfMs: 0, totalMs: 0 };
      total.files += 1;
      total.selfMs += entry.selfMs;
      total.totalMs += entry.totalMs;
    }
  }
  const topImports = Object.entries(imports).sort((a, b) => b[1].selfMs - a[1].selfMs).slice(0, 15)
    .map(([module, entry]) => ({ module, ...entry }));
  return {
    files: rows.length, ...totals, fileMs,
    setupMedianMs: quantile(rows.map((row) => row.setupMs), 0.5), setupP90Ms: quantile(rows.map((row) => row.setupMs), 0.9),
    topImports,
  };
}

function jobTimes(jobs) {
  const at = (value) => (value ? Date.parse(value) : NaN);
  return (jobs?.jobs ?? []).filter((job) => job.started_at && job.completed_at).map((job) => {
    // A job no runner ever took still gets a started_at; all of its time was waiting, and none of it is billed.
    const ran = Boolean(job.runner_name);
    const runMs = ran ? at(job.completed_at) - at(job.started_at) : 0;
    return {
      name: job.name, conclusion: ran ? job.conclusion : `${job.conclusion}, no runner`, labels: job.labels,
      queueMs: Math.max(0, (ran ? at(job.started_at) : at(job.completed_at)) - at(job.created_at)), runMs,
      // GitHub bills each job in whole minutes, rounded up.
      billedMinutes: Math.ceil(runMs / 60000), createdAt: job.created_at, completedAt: job.completed_at,
    };
  });
}

const resultsDir = args.results;
// download-artifact puts each artifact in a folder of its own name, except when the pattern matches only one, which
// it extracts straight into the results folder; every folder holding a meta.json is one suite job.
const suiteDirs = (dir) => [
  ...(existsSync(path.join(dir, "meta.json")) ? [dir] : []),
  ...readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .flatMap((entry) => suiteDirs(path.join(dir, entry.name))),
];
const suites = suiteDirs(resultsDir).map((dir) => {
  const timerRows = readdirSync(dir).filter((file) => /^setup-\d+\.jsonl$/.test(file))
    .flatMap((file) => readFileSync(path.join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  const meta = readJson(path.join(dir, "meta.json")) ?? {};
  return {
    artifact: `suite-${meta.os}-s${meta.shard}-r${meta.repeat}`, meta,
    tests: testCounts(readJson(path.join(dir, "vitest.json"))),
    diagnostics: diagnostics(readJson(path.join(dir, "diagnostics.json")) ?? []),
    timer: timerRows.length ? setupTimer(timerRows) : undefined,
  };
}).sort((a, b) => a.artifact.localeCompare(b.artifact));
const jobs = jobTimes(readJson(args.jobs ?? ""));
const summary = { suites, jobs };
if (args.json) writeFileSync(args.json, JSON.stringify(summary, null, 2));

const lines = ["## Daemon suite profile", ""];
const meta = suites[0]?.meta ?? {};
lines.push(`Tested \`${meta.repository ?? "?"}\` at \`${meta.sha ?? "?"}\` (asked for \`${meta.ref ?? "?"}\`), setup timing ${meta.timed ? "on" : "off"}.`, "");
lines.push("| Suite job | Exit | Suite step | Files | Passed | Failed | Skipped | Todo | Setup share | Setup median / p90 |",
  "|---|---|---|---|---|---|---|---|---|---|");
for (const suite of suites) {
  const { counts } = suite.tests;
  const d = suite.diagnostics;
  lines.push(`| ${suite.artifact} | ${suite.meta.exit ?? "?"} | ${suite.meta.suiteSeconds ?? "?"} s | ${suite.tests.files} | ${counts.passed} | ${counts.failed} | ${counts.skipped + counts.pending} | ${counts.todo} | ${pct(d.setupMs, d.fileMs)} of ${sec(d.fileMs)} | ${ms(d.setupMedianMs)} / ${ms(d.setupP90Ms)} |`);
}
lines.push("", "Setup share is Vitest's per-file setup time over the sum of setup, collect, prepare, environment and test time across files.");
for (const suite of suites.filter((s) => s.timer)) {
  const t = suite.timer;
  lines.push("", `### Setup span by operation: ${suite.artifact}`, "",
    `${t.files} files in ${t.workers} workers. Span total ${sec(t.totalMs)}, median ${ms(t.medianMs)}, p90 ${ms(t.p90Ms)}; first file in a worker ${ms(t.firstInWorkerMedianMs)} median; later files ${t.laterMedianMs === undefined ? "none ran" : `${ms(t.laterMedianMs)} median`}. Child processes ${sec(t.spawnMs)} (${pct(t.spawnMs, t.totalMs)}); the rest is imports, file writes and environment work.`,
    "", "| Command | Calls | Files | Total | Mean per file |", "|---|---|---|---|---|");
  for (const [command, entry] of Object.entries(t.commands).sort((a, b) => b[1].ms - a[1].ms)) {
    lines.push(`| \`${command}\` | ${entry.count} | ${entry.files} | ${sec(entry.ms)} | ${ms(entry.ms / t.files)} |`);
  }
  if (suite.diagnostics.topImports.length) {
    lines.push("", "| Slowest imports by self time (summed over files) | Files | Self | Total |", "|---|---|---|---|");
    for (const entry of suite.diagnostics.topImports) {
      lines.push(`| \`${entry.module}\` | ${entry.files} | ${sec(entry.selfMs)} | ${sec(entry.totalMs)} |`);
    }
  }
}
if (jobs.length) {
  const suiteJobs = jobs.filter((job) => job.name.startsWith("suite"));
  const start = Math.min(...jobs.map((job) => Date.parse(job.createdAt)));
  const end = Math.max(...suiteJobs.map((job) => Date.parse(job.completedAt)));
  lines.push("", "### Jobs", "", "| Job | Conclusion | Queued | Ran | Billed minutes |", "|---|---|---|---|---|");
  for (const job of jobs) lines.push(`| ${job.name} | ${job.conclusion} | ${sec(job.queueMs)} | ${sec(job.runMs)} | ${job.billedMinutes} |`);
  const byOs = {};
  for (const job of jobs) {
    const os = (job.labels ?? []).find((label) => /macos|ubuntu/.test(label)) ?? "other";
    byOs[os] = (byOs[os] ?? 0) + job.billedMinutes;
  }
  lines.push("", `Wall time from the first job queued to the last suite job finished, queueing included: ${sec(end - start)}.`,
    `Billed runner-minutes by runner: ${Object.entries(byOs).map(([os, minutes]) => `${os} ${minutes}`).join(", ")} (the summary job itself is not counted).`);
}
process.stdout.write(`${lines.join("\n")}\n`);
