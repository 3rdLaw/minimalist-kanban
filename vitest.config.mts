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
      include: ["src/**"],
    },
  },
  resolve: {
    conditions: ["browser"],
    alias: {
      obsidian: path.resolve(import.meta.dirname, "./tests/mocks/obsidian.ts"),
    },
  },
});
