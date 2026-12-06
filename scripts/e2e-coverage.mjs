#!/usr/bin/env node
// E2E coverage of src/: `npm run test:e2e:coverage` (an E2E filter passes
// through; `-- --report-only` re-maps the last run without running it).
//
// 1. Builds main.js unminified with an inline sourcemap (esbuild "coverage" mode).
// 2. Runs the sandbox e2e suite with E2E_COVERAGE set: sanity.e2e.ts turns on
//    V8 precise coverage in the renderer through the webContents debugger and
//    writes the plugin script's counts and source at the end.
// 3. Rebuilds production main.js, whatever the suite did: main.js is
//    gitignored, but the next `npm run test:e2e` or a copy to the test vault
//    must not pick up the coverage build.
// 4. Maps the counts back to src/ through the sourcemap (ast-v8-to-istanbul,
//    what @vitest/coverage-v8 uses; .svelte files map through esbuild-svelte's
//    own sourcemaps) and reports text + html to coverage/e2e/.
//    If coverage/coverage-final.json exists (from `npm run test:coverage`),
//    also reports unit + e2e combined to coverage/combined/.
//
// The converter and istanbul libraries are @vitest/coverage-v8's own
// dependencies, imported transitively; a vitest major bump may move them.
// Sandbox only: the live target runs whichever checkout's build the vault's
// symlink points at. Shared with fleet-tables in spirit, not byte for byte.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "acorn";
import convert from "ast-v8-to-istanbul";
import { createCoverageMap } from "@vitest/istanbul-lib-coverage";
import { create, createContext } from "@vitest/istanbul-lib-report";

const root = path.resolve(import.meta.dirname, "..");
const outRoot = path.join(root, "coverage");
const rawDir = path.join(outRoot, "e2e-raw");
const mainJs = path.join(root, "main.js");
const pluginId = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")).id;

function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  return r.status ?? 1;
}

// --report-only: re-map the last run's coverage/e2e-raw without running the
// suite again (the bundle it was taken on is kept there too).
const reportOnly = process.argv.includes("--report-only");
const bundleCopy = path.join(rawDir, "main.js");
let suiteStatus = 0;
if (!reportOnly) {
  fs.rmSync(rawDir, { recursive: true, force: true });
  if (run("node", ["esbuild.config.mjs", "coverage"]) !== 0) process.exit(1);
  fs.mkdirSync(rawDir, { recursive: true });
  fs.copyFileSync(mainJs, bundleCopy);
  try {
    suiteStatus = run("npx", ["tsx", "tests/e2e/sanity.e2e.ts"], { E2E_COVERAGE: rawDir, E2E_TARGET: "sandbox" });
  } finally {
    const restored = run("npm", ["run", "build"]);
    if (restored !== 0) console.error("\n  WARNING: production rebuild failed; main.js is still the coverage build.");
  }
}
const bundle = fs.readFileSync(bundleCopy, "utf8");

const rawFile = path.join(rawDir, "coverage.json");
if (!fs.existsSync(rawFile)) {
  console.error(`\n  No coverage written (${rawFile}); the suite exited ${suiteStatus}.`);
  process.exit(1);
}

// Obsidian runs a plugin as
//   __obsidianPluginScript(document.currentScript,(function anonymous(require,module,exports){<main.js>
//   }))//# sourceURL=plugin:<id>
// without main.js's sourceMappingURL comment, so the map comes from the file
// on disk and the wrapper's length is where main.js starts in the script.
const mapMatch = /\/\/# sourceMappingURL=data:application\/json;base64,(\S+)\s*$/.exec(bundle);
if (!mapMatch) throw new Error("main.js has no inline sourcemap: not a coverage build?");
const sourceMap = JSON.parse(Buffer.from(mapMatch[1], "base64").toString("utf8"));
const code = bundle.slice(0, mapMatch.index);
const ast = parse(code, { ecmaVersion: "latest", sourceType: "script", locations: true });

const instances = JSON.parse(fs.readFileSync(rawFile, "utf8")).filter((s) => s.url === `plugin:${pluginId}`);
// An instance from before a window reload (the mobile tests' emulateMobile)
// has counts but no source: every instance is the same main.js in the same
// wrapper, so it takes the offset found in one that has its source.
const withSource = instances.filter((s) => s.source !== null);
if (withSource.length === 0) throw new Error("no plugin script instance came with its source");
const offsets = new Set(withSource.map((s) => s.source.indexOf(code)));
if (offsets.has(-1)) throw new Error("the plugin script in the renderer is not this main.js");
if (offsets.size !== 1) throw new Error(`plugin script instances disagree on the wrapper offset: ${[...offsets]}`);
const [wrapperLength] = offsets;
const map = createCoverageMap({});
for (const inst of instances) {
  const data = await convert({
    code,
    ast,
    wrapperLength,
    sourceMap,
    coverage: { url: pathToFileURL(mainJs).href, functions: inst.functions },
  });
  map.merge(data);
}
// esbuild's helpers map to no source; only src/ is reported.
map.filter((file) => file.startsWith(path.join(root, "src") + path.sep));

function report(coverageMap, dir, title) {
  const context = createContext({ dir, coverageMap });
  console.log(`\n  ${title} (html: ${path.relative(root, dir)}/index.html)`);
  create("text").execute(context);
  create("html").execute(context);
  create("json-summary").execute(context);
  create("json").execute(context);
}

console.log(`\n  ${instances.length} plugin script instance(s), ${instances.length - withSource.length} without source; suite exit ${suiteStatus}`);
report(map, path.join(outRoot, "e2e"), "E2E coverage of src/");

const unitFile = path.join(outRoot, "coverage-final.json");
if (fs.existsSync(unitFile)) {
  const combined = createCoverageMap(JSON.parse(fs.readFileSync(unitFile, "utf8")));
  combined.merge(map);
  // Indicative: vitest maps the TS through vite's transform and this through
  // esbuild's, so the two statement maps do not line up exactly and a file's
  // statement total is a union of both. Lines and functions are the
  // trustworthy columns here.
  report(combined, path.join(outRoot, "combined"), "Unit + e2e coverage of src/ (lines/functions are the reliable columns)");
}
process.exit(suiteStatus);
