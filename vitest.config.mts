import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import path from "path";

export default defineConfig({
  // vite-plugin-svelte 7 owns `compilerOptions.generate`, and `hot` is no
  // longer a valid option — both were rejected as invalid config when passed.
  plugins: [svelte()],
  test: {
    include: ["tests/**/*.test.ts"],
    // The e2e suites are not vitest's, and tests/mobile/node_modules (the
    // Android harness's own install) ships test files of its own. Setting
    // `exclude` replaces vitest's default, so node_modules is listed again.
    exclude: ["tests/e2e/**", "tests/mobile/**", "**/node_modules/**"],
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    globals: true,
    coverage: {
      provider: "v8",
      // Only the plugin's own source (.ts and .svelte); files no unit test
      // imports still appear, at 0%. Type-only declarations have no code.
      include: ["src/**"],
      exclude: ["src/**/*.d.ts"],
      // skipFull off: the text table lists every file, fully covered ones too.
      // json is coverage-final.json, which `npm run test:e2e:coverage` merges
      // into coverage/combined/.
      reporter: [["text", { skipFull: false }], "html", "json"],
      reportsDirectory: "./coverage",
      // A ratchet, not a target: the unit suite's measured totals
      // (2026-12-06: 94.95% lines, 93.1% statements, 85.4% branches, 89.36%
      // functions) rounded down, so `npm run test:coverage` fails when a
      // change lowers them. Raise them as coverage rises; lowering one is a
      // decision to state in the commit. Only the coverage run checks them:
      // `npm test` and the verify gate collect no coverage.
      thresholds: { lines: 94, statements: 93, branches: 85, functions: 89 },
    },
  },
  resolve: {
    conditions: ["browser"],
    alias: {
      obsidian: path.resolve(import.meta.dirname, "./tests/mocks/obsidian.ts"),
    },
  },
});
