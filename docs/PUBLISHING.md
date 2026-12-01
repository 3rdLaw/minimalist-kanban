# Publishing

## Prerequisites

```bash
npm install
```

## Linting

Run the Obsidian ESLint plugin to catch review-bot issues before submitting:

```bash
npm run lint
```

This runs `eslint-plugin-obsidianmd` with the recommended ruleset, checking for sentence case, forbidden APIs, `any` types, and other Obsidian plugin guidelines, then `npm run check` (svelte-check) and `npm run check:tests` (tsc on `tests/`).

eslint covers the `.svelte` components as well as the `.ts` files. The recommended config only applies its rules to JS/TS file globs, so `eslint.config.mjs` has a block for `src/**/*.svelte` that parses them with `svelte-eslint-parser` (TypeScript parser for the scripts, typed through `tsconfig.check.json`) and applies the same `obsidianmd/*` rules. They need that type information: `obsidianmd/no-unsupported-api`, for one, compares each Obsidian API a file uses against `minAppVersion`, using the version of the `obsidian` typings that first declares it. Up to 0.11.4 the `.svelte` files were not linted at all, which is how a `minAppVersion` too low for `MarkdownRenderer.render` shipped (see below). svelte-check type-checks the components against the current typings, so it catches an API Obsidian no longer publishes, but it has no notion of `minAppVersion`. The `tests/` directory is not linted by eslint (it is typechecked only); it does not ship, so the Obsidian rules do not apply to it.

All three should be clean — zero errors *and* zero warnings. Two rules are switched off for a single file each, with the reasoning recorded inline in `eslint.config.mjs`:

| Rule | File | Why |
|---|---|---|
| `obsidianmd/prefer-create-el` | `LinkSuggest.ts` | Its suggested `doc.win.createDiv()` does not type-check — Obsidian declares `createDiv` as a bare global, not a `Window` member. The pop-out correctness the rule is protecting is already handled via `ownerDocument`/`defaultView`. |
| `obsidianmd/settings-tab/prefer-setting-definitions` | `settings.ts` | Needs `minAppVersion` ≥ 1.13.0 (see below). |

### Deferred: declarative settings API

`PluginSettingTab.getSettingDefinitions()` (Obsidian 1.13.0+) would put this plugin's five toggles into Obsidian's settings search. It is deliberately not adopted yet, because `manifest.json` declares `minAppVersion: 1.3.5` and taking the API means raising that to `1.13.0`.

When that trade is worth making, note that it is not a pure swap: the default `setControlValue()` only persists `plugin.settings`, while this plugin's `saveSettings()` additionally walks open leaves and calls `KanbanView.onSettingsChanged()` so that live boards re-render. Override `setControlValue()` to route through `saveSettings()`, or changing a toggle will stop updating open boards until they are reopened.

### Why `minAppVersion` is 1.3.5

It was 1.1.13 (a beta that was never publicly downloadable) up to 0.11.4, and that was wrong: `Item.svelte` renders card titles with `MarkdownRenderer.render`, which Obsidian 1.2.8 and earlier do not have, so on those versions no board renders at all. eslint did not catch it because it did not lint `.svelte` files then; for the `.ts` files alone the floor would be 1.1.7 (`HTMLElement.setCssProps`). Measured in the e2e sandbox (`E2E_OBSIDIAN_VERSION`/`E2E_OBSIDIAN_INSTALLER`), app version x installer:

| app | installer (Chromium) | result |
|---|---|---|
| 1.1.15 | 1.1.15 (106) | 2/28: every board test fails, `MarkdownRenderer.render is not a function` |
| 1.2.8 | 1.2.8 (112) | fails the same way |
| 1.3.3 | 1.1.9 (106), the oldest installer 1.3.x accepts | 28/28 |
| 1.3.3 | 1.3.3 (112) | 28/28 |
| 1.3.5 | 1.3.5 | 29/29 |
| 1.12.7 | 1.12.7 (142) | 28/28 (the suite's default) |
| 1.15.1 | 1.15.1 (150) | 28/28 |

Same engine (Chromium 112) failing on 1.2.8 and passing on 1.3.3 is what makes this an app-API floor, not an engine one. 1.3.0-1.3.2 were betas and cannot be downloaded to test, so 1.3.3, the first public 1.3, is the lowest version the plugin runs on. The declared floor is 1.3.5 rather than 1.3.3, because that is what `obsidianmd/no-unsupported-api` accepts: the `obsidian` typings first declare `MarkdownRenderer.render` in 1.3.5, and the rule goes by the typings, not by what a given app build happens to contain. Raising the floor two patch releases costs nothing in practice, and keeps the lint gate enforcing rather than overridden. The engine is not something `minAppVersion` can gate (the installer on desktop, the system WebView on Android); the one engine-dependent style, `field-sizing: content` on the card editor (Chromium 123+), has a JavaScript fallback (`autoResize` in `Item.svelte`).

## Unit tests

```bash
# Run all tests
npm test

# Single file
npx vitest run tests/parser.test.ts
```

350 tests across 10 files (parser, parser properties, reconcile, item, lane, board, link-suggest, main, kanban-view, settings). All run in jsdom with mocked Obsidian API and SortableJS.

## E2E tests

```bash
npm run build && npm run test:e2e   # sandboxed headless Obsidian, no setup beyond npm ci
npm run test:mobile                 # real Obsidian Android app in an emulator
npm run verify                      # lint, unit, build, desktop e2e and Android, in order
```

The desktop suite downloads and starts its own pinned Obsidian, so it needs no
running app and no display; `npm run test:e2e:live` drives the Obsidian you
have open instead (one-time `./tests/e2e/setup.sh`, then open the test vault,
disable restricted mode and enable the plugin). See TESTING.md. The Android
suite needs a one-time emulator setup; see MOBILE-E2E.md.

## Creating a release

1. Bump the version. `npm version` writes `package.json` and `package-lock.json`, then runs `version-bump.mjs` (npm's `version` lifecycle script) to carry the new version into `manifest.json` and add a `versions.json` entry pointing at the current `minAppVersion`:

   ```bash
   npm version --no-git-tag-version minor   # or patch / major
   ```

   `--no-git-tag-version` leaves the commit and tag to you. It touches four files but only stages two: `version-bump.mjs` runs `git add manifest.json versions.json`, so `package.json` and `package-lock.json` are left modified but unstaged.

   Dropping the flag lets npm commit and tag in one step, but it requires a clean working tree and tags as `v0.10.0` — this repo's existing tags have no `v`. Run `npm config set tag-version-prefix ""` once if you want that form.

   If a release needs a **higher** `minAppVersion`, edit `manifest.json` first: `version-bump.mjs` copies whatever is in `minAppVersion` into the new `versions.json` entry. Obsidian reads `versions.json` to offer installations older than the current minimum the newest plugin version they can still run, so past entries must not be rewritten.

2. Run every check, which also builds the production bundle:

   ```bash
   VERIFY_REQUIRE_MOBILE=1 npm run verify
   npm audit
   ```

   `npm run verify` runs lint, the unit tests, the build, the desktop e2e suite
   and the Android suite, stopping at the first failure. With
   `VERIFY_REQUIRE_MOBILE=1` a machine without the Android emulator fails
   instead of skipping it. When no emulator is available, run plain
   `npm run verify` and say in the release notes or commit message that the
   Android stage was skipped: its summary line reads `SKIPPED (not set up)`,
   which is not an Android pass.

3. Review any audit findings. Dev-only vulnerabilities (in test tooling, build tools) are lower risk but production dependencies should be clean.

4. Commit the version bump as `<version> - <summary>`, then tag that commit with the version from `manifest.json`, with no `v` prefix:

   ```bash
   git tag 0.11.4
   ```

5. Push the branch and the tag to every remote.

A release ends there. This repo no longer publishes GitHub releases; the last one was 0.6.0, before Obsidian changed its plugin release process. The tag and the version in `manifest.json` and `versions.json` are the record of each release. `main.js` is gitignored, so build it from the tag (`npm ci && npm run build`) whenever a bundle is needed.
