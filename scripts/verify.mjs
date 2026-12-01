#!/usr/bin/env node
// `npm run verify`: every check this repo has, in order, stopping at the first
// failure, with a per-stage summary at the end.
//
// Repo-agnostic: the same file serves every plugin repo with this harness;
// keep the copies identical. What each stage runs comes from the "verify"
// field of package.json (npm script names per stage), e.g.
//
//   "verify": { "lint": ["lint", "typecheck"], "unit": ["test"], "build": ["build"],
//               "e2e": ["test:e2e"], "mobile": ["test:mobile"] }
//
// A stage with no entry, or an empty list, is left out.
//
// The mobile stage runs with MOBILE_E2E_OPTIONAL=1, so a machine without the
// Android setup skips it (its runner exits 77 after printing what is missing)
// instead of failing. VERIFY_REQUIRE_MOBILE=1 makes that a failure.
//
//   npm run verify
//   npm run verify -- --skip mobile
//   npm run verify -- --only lint,unit
//   VERIFY_REQUIRE_MOBILE=1 npm run verify

import { spawnSync } from "node:child_process";
import fs from "node:fs";

const STAGES = [
  { id: "lint", label: "lint/typecheck" },
  { id: "unit", label: "unit tests" },
  { id: "build", label: "build" },
  { id: "e2e", label: "desktop e2e" },
  { id: "mobile", label: "Android" },
];
const SKIP_EXIT = 77;

function usage(msg) {
  if (msg) console.error(`verify: ${msg}`);
  console.error(`usage: npm run verify [-- --skip a,b | --only a,b]   stages: ${STAGES.map((s) => s.id).join(", ")}`);
  process.exit(2);
}

function parseArgs(argv) {
  const sets = { skip: new Set(), only: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(skip|only)(?:=(.*))?$/.exec(argv[i]);
    if (!m) usage(`unknown argument ${argv[i]}`);
    const value = m[2] ?? argv[++i];
    if (!value) usage(`--${m[1]} needs a stage list`);
    for (const id of value.split(",").filter(Boolean)) {
      if (!STAGES.some((s) => s.id === id)) usage(`unknown stage "${id}"`);
      sets[m[1]].add(id);
    }
  }
  if (sets.skip.size && sets.only.size) usage("use --skip or --only, not both");
  return sets;
}

const fmt = (ms) => `${(ms / 1000).toFixed(1)}s`;

function main() {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf-8"));
  const config = pkg.verify;
  if (!config) usage('package.json has no "verify" field (see the header of this script)');
  const { skip, only } = parseArgs(process.argv.slice(2));
  const strictMobile = process.env.VERIFY_REQUIRE_MOBILE === "1";

  const results = [];
  let failed = null;
  const started = Date.now();
  for (const stage of STAGES) {
    const scripts = config[stage.id] ?? [];
    if (!scripts.length) continue;
    const r = { ...stage, scripts, status: "", note: "", ms: 0 };
    results.push(r);
    if (failed) { r.status = "SKIPPED"; r.note = `(${failed.label} failed)`; continue; }
    if (skip.has(stage.id) || (only.size && !only.has(stage.id))) {
      r.status = "SKIPPED"; r.note = "(not selected)"; continue;
    }
    for (const s of scripts) {
      if (!pkg.scripts?.[s]) usage(`stage ${stage.id}: no npm script "${s}"`);
    }

    console.log(`\n=== verify: ${stage.label} (${scripts.map((s) => `npm run ${s}`).join(", ")})\n`);
    const env = { ...process.env };
    // Strict mode too, so "not set up" (77) stays distinguishable from a failure.
    if (stage.id === "mobile") env.MOBILE_E2E_OPTIONAL = "1";
    const t0 = Date.now();
    r.status = "PASS";
    for (const s of scripts) {
      const p = spawnSync("npm", ["run", "--silent", s], { stdio: "inherit", env });
      if (p.status === SKIP_EXIT && stage.id === "mobile" && !strictMobile) {
        r.status = "SKIPPED";
        r.note = "(not set up) — see instructions above";
        break;
      }
      if (p.status !== 0) {
        r.status = "FAIL";
        r.note = p.signal ? `(npm run ${s}: ${p.signal})` : `(npm run ${s}: exit ${p.status})`;
        if (stage.id === "mobile" && strictMobile && p.status === SKIP_EXIT) {
          r.note = "(not set up, and VERIFY_REQUIRE_MOBILE=1) — see instructions above";
        }
        failed = r;
        break;
      }
    }
    r.ms = Date.now() - t0;
  }

  const width = Math.max(...results.map((r) => r.label.length));
  console.log("\n=== verify: summary\n");
  for (const r of results) {
    const time = (r.ms ? fmt(r.ms) : "").padStart(7);
    console.log(`  ${(r.label + ":").padEnd(width + 1)} ${r.status.padEnd(7)} ${time}  ${r.note}`.trimEnd());
  }
  const mobileSkipped = results.find((r) => r.id === "mobile" && r.note.startsWith("(not set up)"));
  console.log(`\n  total ${fmt(Date.now() - started)}`);
  if (failed) {
    console.log(`\nverify: FAILED at ${failed.label}`);
    process.exit(1);
  }
  if (mobileSkipped) {
    console.log("\nverify: passed, but Android: SKIPPED (not set up) — see instructions above." +
      "\n        This is not an Android pass.");
  } else {
    console.log("\nverify: passed");
  }
}

main();
