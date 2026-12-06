import esbuild from "esbuild";
import esbuildSvelte from "esbuild-svelte";
import sveltePreprocess from "svelte-preprocess";
import { builtinModules } from "module";
import process from "process";

const isProd = process.argv[2] === "production";
// One-shot, unminified, inline sourcemap: the build scripts/e2e-coverage.mjs
// runs the sandbox e2e suite on, so the renderer's V8 coverage maps back to
// src/ (the .svelte files included, through esbuild-svelte's own maps). That
// script rebuilds production afterwards.
const isCoverage = process.argv[2] === "coverage";

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/*",
    "node:*",
    ...builtinModules,
  ],
  format: "cjs",
  target: "es2018",
  outfile: "main.js",
  sourcemap: isProd ? false : "inline",
  treeShaking: true,
  minify: isProd,
  logLevel: "info",
  plugins: [
    esbuildSvelte({
      preprocess: sveltePreprocess(),
      compilerOptions: { css: "injected" },
    }),
  ],
});

if (isProd || isCoverage) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
