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

This runs `eslint-plugin-obsidianmd` with the recommended ruleset, checking for sentence case, forbidden APIs, `any` types, and other Obsidian plugin guidelines. It then runs `npm run check` (svelte-check), which type-checks the `.svelte` component scripts against the Obsidian typings — the only thing that catches a call to an API Obsidian no longer publishes.

Both should be clean — zero errors *and* zero warnings. Two rules are switched off for a single file each, with the reasoning recorded inline in `eslint.config.mjs`:

| Rule | File | Why |
|---|---|---|
| `obsidianmd/prefer-create-el` | `LinkSuggest.ts` | Its suggested `doc.win.createDiv()` does not type-check — Obsidian declares `createDiv` as a bare global, not a `Window` member. The pop-out correctness the rule is protecting is already handled via `ownerDocument`/`defaultView`. |
| `obsidianmd/settings-tab/prefer-setting-definitions` | `settings.ts` | Needs `minAppVersion` ≥ 1.13.0 (see below). |

### Deferred: declarative settings API

`PluginSettingTab.getSettingDefinitions()` (Obsidian 1.13.0+) would put this plugin's four toggles into Obsidian's settings search. It is deliberately not adopted yet, because `manifest.json` declares `minAppVersion: 1.1.13` and taking the API means raising that to `1.13.0`.

When that trade is worth making, note that it is not a pure swap: the default `setControlValue()` only persists `plugin.settings`, while this plugin's `saveSettings()` additionally walks open leaves and calls `KanbanView.onSettingsChanged()` so that live boards re-render. Override `setControlValue()` to route through `saveSettings()`, or changing a toggle will stop updating open boards until they are reopened.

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

2. Build the production bundle:

   ```bash
   npm run build
   ```

3. Run the full check suite:

   ```bash
   npm run lint && npm test && npm audit
   ```

   Review any audit findings. Dev-only vulnerabilities (in test tooling, build tools) are lower risk but production dependencies should be clean.

4. Commit the version bump as `<version> - <summary>`, then tag that commit with the version from `manifest.json`, with no `v` prefix:

   ```bash
   git tag 0.11.4
   ```

5. Push the branch and the tag to every remote.

A release ends there. This repo no longer publishes GitHub releases; the last one was 0.6.0, before Obsidian changed its plugin release process. The tag and the version in `manifest.json` and `versions.json` are the record of each release. `main.js` is gitignored, so build it from the tag (`npm ci && npm run build`) whenever a bundle is needed.
