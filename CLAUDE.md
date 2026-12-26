# Agent guide

Guidance for coding agents working in this repository. `AGENTS.md` is a symlink
to this file. It is deliberately short: the detail lives in the docs below, and
those docs are the source of truth.

Minimalist Kanban is an Obsidian community plugin (Svelte 5 + TypeScript,
bundled with esbuild) that renders Markdown files as Kanban boards. The
Markdown file is the source of truth for every board.

## Read first

- [README.md](README.md): what the plugin does, the board file format, settings.
- [ARCHITECTURE.md](docs/ARCHITECTURE.md): data flow, file overview, and the
  numbered design constraints. Read the constraints before changing how the
  board renders, saves, or reacts to external changes.
- [TESTING.md](docs/TESTING.md): the e2e harness and its flake patterns. Read it
  before touching `tests/e2e/`; several rules are counter-intuitive (the
  `obsidian` CLI reports every error at exit code 0).
- [MOBILE.md](docs/MOBILE.md): Android keyboard and phone layout. Read it before
  changing layout CSS or anything that positions UI on mobile.
- [MOBILE-E2E.md](docs/MOBILE-E2E.md): the real Obsidian Android app in a
  headless emulator (`npm run test:mobile`); setup, limits and quirks.
- [PUBLISHING.md](docs/PUBLISHING.md): lint expectations, version bump, and release.

## Commands

```bash
npm install
npm run build       # production bundle -> main.js (gitignored)
npm run dev         # watch build with inline source maps
npm test            # vitest unit suite (jsdom, mocked Obsidian + SortableJS)
npm run lint        # eslint src/ (.ts and .svelte) + svelte-check (src) + tsc on tests/
npm run test:e2e    # sandboxed headless Obsidian; see below
npm run test:e2e:live  # the Obsidian you have open; see below
npm run test:mobile # real Obsidian Android app in an emulator (MOBILE-E2E.md)
npm run test:coverage      # unit suite with v8 coverage of src/ (coverage/)
npm run test:e2e:coverage  # sandbox e2e with renderer coverage (TESTING.md, "Coverage")
npm run verify      # all of the above in order: lint, unit, build, desktop e2e, Android
```

`npm run verify` stops at the first failing stage and prints a per-stage
summary. Without the Android setup (or with the emulator unavailable) its
Android stage is SKIPPED with instructions, and the summary says plainly that
this is not an Android pass; `VERIFY_REQUIRE_MOBILE=1 npm run verify` makes
that a failure instead. `--skip mobile` / `--only lint,unit` select stages.

`npm run lint` must finish with zero errors and zero warnings. It is three
checks; run them separately (`npx eslint src/`, `npm run check`,
`npm run check:tests`) to see which one failed. eslint lints the `.svelte`
components with the same typed `obsidianmd/*` rules as the `.ts` files
(including `no-unsupported-api` against `minAppVersion`); an Obsidian DOM
helper a component starts using (`createDiv`, `createEl`, ...) needs a jsdom
polyfill in `tests/setup.ts`. A member added to the Obsidian
mock in `tests/mocks/obsidian.ts` needs a matching declaration in
`tests/obsidian-mock.d.ts` (see TESTING.md, "Typechecking the tests").

### E2E tests

`npm run test:e2e` runs the suite in a **sandboxed, headless Obsidian** that it
downloads, starts and stops itself: pinned to 1.15.1, on a copy of the test
vault `tests/e2e/minimalist-kanban-vault/` in `/tmp`, with this checkout's
build. It needs no display, no running Obsidian and no setup beyond `npm ci`
(the first run of a version downloads ~330MB into
`~/.cache/obsidian-e2e/obsidian-cache`). Run it freely, full (~45s) or
filtered. TESTING.md, "The sandbox", has the details and overrides
(`E2E_OBSIDIAN_VERSION`, `E2E_SANDBOX_DISPLAY`, ...).

- **Build first.** The sandbox installs `main.js` from the checkout you run
  in, and `main.js` is gitignored: the suite refuses to start if it is missing
  or older than `src/`. Running from a worktree tests that worktree.
- Run one test with `E2E="<name substring>" npm run test:e2e`.
- Obsidian 1.12.7 and later run headless. Older versions (no CLI, Electron 28)
  need `Xvfb`; beta versions cannot be downloaded without an Insiders
  account. To test an old app version, pair it with an installer no newer
  than it (`E2E_OBSIDIAN_INSTALLER`): a newer installer silently runs its own
  bundled app instead.
- A failing test writes the renderer's state (JSON) and a screenshot (PNG) to
  `~/.cache/obsidian-e2e/<vault>/failures/<run>/` and prints the path under
  the FAIL line. Read those before re-running. A test during which the host
  note `_e2e_host.md` changed fails, and the note is put back.
- In new tests, run page code with `evalFn(fn, ...args)` rather than
  `evaluate("...")`: it is typechecked and needs no escaping. Wait for
  conditions with `waitFor`/`waitUntil` (they poll every 40ms), never a fixed
  `sleep`. TESTING.md has the rules for both.
- `tests/e2e/bridge.ts`, `obsidian-target.ts` and `obsidian-sandbox-setup.mjs`
  are shared byte-for-byte with the fleet-tables repo: change both or neither.

**The live target**, `npm run test:e2e:live`, drives the Obsidian the
maintainer has open instead. Only use it when the installed app itself is
what needs testing. Everything in this list applies to the live target only:

- It needs that Obsidian (1.12+, with its CLI) running with the test vault
  registered and the plugin enabled; `tests/e2e/setup.sh` does the build and
  the symlink. If that isn't available, say so and don't report the live
  suite as passing.
- The vault's plugin directory is a symlink to the checkout that ran
  `setup.sh`, so Obsidian loads that checkout's `main.js`, not necessarily
  yours, at whatever version the app has updated itself to.
- The harness talks to the app through `obsidian-cli`, the socket client
  Obsidian ships beside the app (on PATH, else the snap's
  `/snap/obsidian/current/app/obsidian-cli`): ~10ms a call, no process
  started in the app, so no focus taken, and the bridge stays off. It waits
  for the vault to answer `eval` first, since the first command opens a vault
  that is not open. Without a reachable client, or with
  `E2E_LIVE_CLI=obsidian`, it falls back to the `obsidian` launcher (a whole
  app process per call) plus the bridge; `E2E_LIVE_CLI=<path>` names another
  client. The run header says which it got.
- A snap install refreshes itself, so the app's version can change between
  two runs: when a live run breaks and the sandbox does not, check
  `snap list obsidian` first.
- The snap needs no session environment. Under the flatpak, every `obsidian`
  call needed the graphical session's (`DISPLAY`, `WAYLAND_DISPLAY`,
  `XAUTHORITY`; on systemd, `systemctl --user show-environment` has the
  current values) and without it died with status 139 (SIGSEGV), which looks
  like an Obsidian or harness fault and is not. A `dbus ... system_bus_socket`
  line on stderr is benign.
- Obsidian is the developer's running application, not a test fixture. Never
  kill or restart it to clear state. If tests fail or hang, re-run them; a test
  that needs a clean plugin reloads the plugin. (The sandbox's processes are
  the suite's own, and it stops them.)
- Another agent may be driving the same app: serialise live runs with
  `flock ~/.cache/obsidian-e2e/run.lock npm run test:e2e:live`.
- The two mobile tests use `app.emulateMobile()`, which on the live app sets a
  flag shared with the maintainer's real vault. They belong in the sandbox.

## Working rules

- **Builds go to the test vault only.** Don't copy `main.js`, `manifest.json`
  or `styles.css` into any other vault. Deploying decides what the
  maintainer's synced devices run, so stop at "built and verified, ready to
  deploy" and leave the copy to them.
- **No Notice on routine success.** A successful action should show itself
  (the card moves, the menu closes). Reserve `new Notice(...)` for failures and
  for outcomes the user would not otherwise see, such as a write that no-oped
  or only partly applied. The existing undo toast is the deliberate exception:
  it offers an action, not a confirmation.
- **Never lose typed text.** External changes update the open board in place
  when they can, and any text a remount destroys is handed back in a draft
  notice (ARCHITECTURE.md, constraint 7). Keep both properties when touching
  `KanbanView.setViewData`, `reconcile.ts`, or input handling.
- **Verify mobile behaviour in the Android emulator.** `app.emulateMobile(true)`
  on desktop does not reproduce the Android keyboard resize; the real Obsidian
  Android app in an emulator does (`--keyboard-height` 0 -> 336px, viewport
  unchanged, the view shrinks by the keyboard). Verify keyboard, touch and
  phone-layout changes with `npm run build && npm run test:mobile`
  (MOBILE-E2E.md). If the emulator is not set up, or is busy (`adb devices`
  shows one you did not start: leave it alone), say the change is unverified
  rather than claiming it works. Still beyond it: iOS, and anything
  device-specific (a particular phone's keyboard, a newer WebView).
- **Svelte components are plain JavaScript in legacy mode** with callback
  props (ARCHITECTURE.md, constraints 4 and 5). Don't convert them to runes or
  `lang="ts"` as a side effect of other work.
- **Keep `minAppVersion` where it is** unless the change requires raising it;
  PUBLISHING.md explains the trade-off (for example the deferred declarative
  settings API).
- **The Obsidian workflow is shared with another plugin.** The maintainer's
  fleet-tables plugin (a separate, private repository) uses the same e2e
  approach, `obsidian` CLI setup and working rules, and each repository keeps
  its own copy of them. When you learn something about that shared workflow
  here (the CLI, the e2e bridge, flake patterns, these rules), say so, so it
  can be carried over.

## Commits and releases

- Commit subjects are short, sentence-case descriptions of the user-visible
  effect ("Keep a card's text when making a note from it"). Test-harness-only
  work is prefixed `e2e:`. Release commits are `<version> - <summary>`.
- Tags have no `v` prefix (`0.11.2`, not `v0.11.2`), and must match
  `manifest.json`.
- The release flow is in PUBLISHING.md: `npm version --no-git-tag-version
  <patch|minor|major>`, `VERIFY_REQUIRE_MOBILE=1 npm run verify` (or plain
  `npm run verify`, stating that Android was skipped, when no emulator is
  available), `npm audit`, then the release commit, a tag and a push. There are no GitHub
  releases any more (the last was 0.6.0). Tagging and pushing are the
  maintainer's call; don't do them unless asked.
