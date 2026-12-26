# Testing

```bash
npm test              # vitest unit suite
npm run lint          # eslint + svelte-check (src) + tsc (tests)
npm run check:tests   # typecheck everything under tests/ on its own
npm run build         # the sandbox tests this checkout's main.js
npm run test:e2e      # a sandboxed, headless Obsidian (~45s)
npm run test:e2e:live # the Obsidian you have open (~2 min)
npm run test:mobile   # the real Android app in an emulator: docs/MOBILE-E2E.md
npm run test:coverage      # unit suite with v8 coverage of src/ (coverage/)
npm run test:e2e:coverage  # sandbox e2e with renderer coverage (coverage/e2e/)
```

This file is about the desktop suite. The Android one (real Obsidian for
Android in an emulator, which reproduces the soft keyboard) has its own setup
and is documented in [MOBILE-E2E.md](MOBILE-E2E.md).

The e2e suite in `tests/e2e/sanity.e2e.ts` drives a real Obsidian through its
CLI. The vault is `tests/e2e/minimalist-kanban-vault/`, tracked in git. There
are two targets, picked by `E2E_TARGET` (default `sandbox`); the suite prints
which one it is driving before the first test.

### The sandbox (default)

A throwaway Obsidian the suite starts and stops itself
(`tests/e2e/obsidian-target.ts`):

- **Version**: pinned to **1.15.1** by `SANDBOX_OBSIDIAN_VERSION` in
  `sanity.e2e.ts`; override with `E2E_OBSIDIAN_VERSION=1.16.2` (or `latest`).
  The installer defaults to the same version (`E2E_OBSIDIAN_INSTALLER`
  overrides; if that one does not exist, the newest compatible one is used).
- **Download and cache**: the `obsidian-launcher` dev dependency fetches the
  official release assets from GitHub into
  `~/.cache/obsidian-e2e/obsidian-cache` on first use of a version, roughly
  330MB per version (app plus installer). Beta builds need an Insiders
  account, so they cannot be used (1.1.13, the old `minAppVersion`, was one).
- **App and installer are separate**: the app (`obsidian.asar`, what
  `minAppVersion` gates) and the installer (Electron, so the Chromium engine)
  are picked independently, but Obsidian loads the **newer** of the app it is
  given and the one bundled in the installer. An old app with a newer
  installer therefore runs the installer's app, while the description line
  still names the old one (measured: app 1.2.8 with installer 1.15.1 ran
  1.15.1). To test app X, use an installer no newer than X; to test it on an
  older engine, use an older installer (down to the app's
  `minInstallerVersion`). `require('electron').ipcRenderer.sendSync('version')`
  in the page reports the app actually loaded.
- **Running-version check**: after startup the harness reads the app version
  and the Electron version from the running app and fails the run if either
  is not what was asked for (the Electron version an installer ships comes
  from `obsidian-launcher`'s metadata cache). So "app 1.2.8 on installer
  1.15.1" fails at once with the reason, instead of silently testing 1.15.1.
  The run header prints both, read from the running app.
- **Isolation**: its own `--user-data-dir` (single-instance lock,
  localStorage, vault registry) and its own `XDG_RUNTIME_DIR`, on a copy of
  the vault in `/tmp` with the plugin installed from **this checkout's**
  `main.js`, `manifest.json` and `styles.css`. A run from a worktree tests that
  worktree. `main.js` is gitignored here, so the suite refuses to start a
  sandbox if it is missing or older than anything in `src/`: run
  `npm run build` first.
- **Transport**: from 1.12.7 the installer ships `obsidian-cli`, a socket
  client (a few ms a call, no app launch) that the sandbox's runtime dir
  points at the sandbox and nothing else. The bridge is off and
  `plugin:reload` is the CLI's real one. Before 1.12.7 there is no CLI: a
  test-only bootstrap plugin starts the bridge's poller and the bridge carries
  everything.
- **Display**: none needed. From 1.12.7 it runs headless
  (`--ozone-platform=headless`, display variables removed from its
  environment); screenshots in failure artifacts still work. Older installers
  (Electron 28) crash headless and get a private Xvfb instead, which must be on
  `PATH` or from Homebrew (`brew install xorg-server`, no root).
  `E2E_SANDBOX_DISPLAY=window` shows a normal window.
- **Cleanup**: stopped on exit, and by a detached watchdog if the suite is
  killed; its `/tmp` directory goes with it. `E2E_SANDBOX_KEEP=1` keeps the
  files (vault copy, `obsidian.log`) for debugging, and
  `E2E_SANDBOX_ARGS="--remote-debugging-port=9333"` passes Electron switches
  through.
- No lock and no session environment needed; several sandbox runs can run at
  once. A filtered run starts a fresh sandbox, so it always runs the current
  build.

### The live target (`npm run test:e2e:live`)

The Obsidian the maintainer has open, on the git-tracked vault. Everything
below is about this target only:

- `tests/e2e/setup.sh` builds and makes the vault's plugin directory a symlink
  to the checkout that ran it; open the vault once in Obsidian and enable the
  plugin. Obsidian then loads **that** checkout's `main.js`, wherever the suite
  is invoked from, at whatever version the installed app has updated itself
  to. To test a branch, use the sandbox.
- The `obsidian` CLI must inherit the graphical session's `DISPLAY`,
  `WAYLAND_DISPLAY` and `XAUTHORITY` (status 139 otherwise; see CLAUDE.md).
- Obsidian is the developer's running application: never kill or restart it.
- Calls go through the app's `obsidian-cli` when it has one, and otherwise
  through the in-renderer bridge (pattern 7), whose launcher raises the window
  at bootstrap and on the few calls that stay on the CLI.
- **The window does not have focus**, and an unfocused renderer behaves
  differently: `el.focus()` fires no `focus` event, and `Notice.hide()` never
  detaches the notice (it waits on an exit animation that does not finish).
  So the suite turns on Chromium's focus emulation
  (`Emulation.setFocusEmulationEnabled`, through the webContents' debugger) at
  bootstrap and off at the end: the page acts focused, and the window manager's
  focus is left alone. Under the flatpak the launcher raised the window on
  every call, which hid this.
- Serialise runs with any other agent driving the same app:
  `flock ~/.cache/obsidian-e2e/run.lock npm run test:e2e:live`.
- The two desktop "mobile" tests call `app.emulateMobile()`, which on this target sets a
  localStorage flag shared with the maintainer's real vault and reloads their
  window. They still work here, but the sandbox, where the flag lands in its
  own throwaway user-data-dir, is where they belong.

`.claude/e2e-flake-patterns.md` symlinks here. That symlink is not tracked
(`.claude/` is gitignored); this file is the source of truth.

---

## Flake patterns

Hard-won rules for keeping the e2e suite stable. The sibling **fleet-tables**
repo has an e2e harness sharing an ancestor with this one — `cli()`, `test()`
and `showInHostLeaf()` are near-identical — so a defect found in one is worth
checking in the other. Everything below came from diagnosing a real flake that
failed about one test per run, a different test each time.

### 1. The `obsidian` CLI never exits non-zero — so retry timeouts, not text

Every application-level error comes back as **rc=0** with `Error: ...` on
stdout. Measured against the live app, all rc=0:

| condition | output |
|---|---|
| bad vault name | `Vault not found.` |
| unknown subcommand | `Error: Command "frobnicate" not found.` |
| open/delete a missing path | `Error: File "..." not found.` |
| syntax error in `eval` | `Error: Unexpected end of input` |
| exception thrown inside `eval` | `Error: Cannot read properties of undefined ...` |

**`execSync` therefore only throws for transport failures**, in at least three
shapes:

| shape | `status` | `code` | `signal` | stdout/stderr |
|---|---|---|---|---|
| crashed helper | — | — | — | zypak / SIGABRT text in stderr |
| timed out | — | `ETIMEDOUT` | `SIGTERM` | **both empty** |
| silent non-zero exit | set | — | — | **both empty** |

`cli()` used to decide retries by matching **stderr text**, and the list here
was only `event_origin_changed` / `zypak-helper` — so it caught the first shape
and nothing else. The other two carry no text at all and failed their test on
the first blip.

The rule is now structural rather than a list of shapes: because every
application-level outcome is rc=0 + text, **any** throw is transport-level and
is retried. Do not go back to matching stderr text — two of the three shapes
have none, and the third was only discovered after the failure report was
widened to print `status`/`code`/`signal`/`message` alongside stdout/stderr.

### 2. Print the whole error, not the first line

`test()` used to log `err.message.split("\n")[0]` — precisely the line that
omits every diagnostic field. In fleet-tables that single truncation was the
difference between three false starts and an actual diagnosis. Print all of it.

### 3. Never infer success from an rc=0 CLI call

`create` on a taken name does **not** fail. It returns `Created: Name 1.md` at
rc=0, having made a numbered duplicate — while helpers go on to open `Name.md`,
so the test reads the STALE original with the fresh copy orphaned beside it.

Use `createNote()`, which deletes first and then verifies the path `create`
reported. Never call `cli('create ...')` directly.

### 4. The host note is a committed fixture

`tests/e2e/minimalist-kanban-vault/_e2e_host.md` is committed. The suite opens
it and never creates or deletes it. Creating it per run meant any run that
ended without reaching its cleanup left it behind, so the next run orphaned an
`_e2e_host N.md` into the tracked vault. Committing it removes the failure mode
rather than guarding it. Do not re-add a delete for it.

It is deliberately plain prose — no headings, list items or fences — so nothing
in it can render as a lane or card and poison document-wide selectors.

### 5. Poll for anything asynchronous; never sleep for it

Two things routinely take longer than a fixed sleep, and both produce
"No elements found" — a working feature reported as broken:

- **Vault and metadataCache indexing after `create`.** `create` returns before
  either is populated. Poll for what you actually need: the file in
  `app.vault.getAbstractFileByPath`, and for heading suggestions,
  `app.metadataCache.getFileCache(f).headings`.
- **UI that renders asynchronously**, like the link-suggest popup. A single
  `domTextAll()` after `sleep(500)` either catches it or fails the test.

Both `link suggest:` tests were flaking on exactly this. They now poll via
`ensureLinkTarget()` and `waitFor` instead of `sleep(1000)` / `sleep(500)`.

`waitFor()` and `waitUntil()` poll every **40ms** (`POLL_MS`). A bridged call
costs ~24ms, so the old 500ms interval mostly added dead time; dropping it, and
replacing the fixed sleeps that were really waits with polls, took the run
from 141s to 120s without breaking a test. A fast poll also makes a
predicate that never really waited (pattern 8) lose its race sooner, which is
the point. `sleep()` is left only for waits that are genuinely about time — the
CLI retry backoff, and the two places that wait out a debounce to prove
something does *not* happen — and each says so in a comment. Anything else
that sleeps is waiting for a condition: find it and poll for it (`synthDrag`
polls for SortableJS's `sortable-chosen`/`sortable-ghost` classes between its
stages; `clickMenuItem()` polls for the menu item).

### 6. Reset UI state after every test

`test()` runs `resetUiState()` in a `finally` — on pass as well as failure —
dismissing open editors (`.kb-item-edit`, `.kb-lane-title-input`,
`.kb-add-item-input`) and any leftover Obsidian `.menu`. It also empties every
add-card box and dismisses draft notices (`.kb-draft-dismiss`): unsent text left
in a box is rescued into a Notice when the next test's `createNote()` replaces
the file under the open view, and that notice then broke a later test's count.

This is what the observed cascade needed: a link-suggest test threw before its
closing Escape, leaving the card editor open, and the *next* test's wait for
`.kb-item-edit` matched the stale one and timed out. One flake became two
failures, and the second named an innocent test.

Toasts (`.kb-undo-toast`) are deliberately left alone — they expire on their
own, and the archive/undo tests need the plugin's own bookkeeping intact.

### 7. Don't spawn a process per command — the bridge

This is about the **live** target when it has to use the `obsidian` launcher.
In the sandbox, and on a live app with a reachable `obsidian-cli` (the snap
ships one beside the app), the CLI is a socket client that launches nothing,
and the bridge is off. The rest of this section is the fallback.

`obsidian <cmd>` is not a thin client. When this was written it was
`flatpak run md.obsidian.Obsidian <cmd>` (the snap's launcher behaves the same,
~700ms a call): a **full Obsidian launch** that hands
the command to the running instance over Electron's single-instance IPC, then
exits. It costs ~770ms, and the launching instance **takes focus before it
quits** — with Obsidian focused, one `obsidian tabs` fires a window `blur` and
`document.hasFocus()` goes false. At 324 calls a run, that is what made the
machine unusable while the suite ran. `_e2e_host.md` was committed with
`asehae` typed into it: keystrokes that went to the raised window.

Tested and does **not** help: `--nosocket=wayland`, `--nosocket=x11`, clearing
`DESKTOP_STARTUP_ID`/`XDG_ACTIVATION_TOKEN`, GNOME `focus-new-windows='strict'`.
The launch itself is the problem.

Almost no command needs a process — each has a direct equivalent against the
already-loaded `app`. `bridge.ts` installs a poller inside the renderer — one
launch, at bootstrap — that reads a request file and writes a reply: **24ms per
call instead of 770ms, and 324 launches down to 10**. The run went from 2m50s
to about 2m20s (141s measured); polling every 40ms instead of every 500ms
then brought it to about 2 minutes (120s). (fleet-tables went from 974 launches and 8m59s to 8 and 84s.)

- **Every failure path falls back to the CLI**, so the bridge can only make the
  suite faster, never less able to run. `E2E_NO_BRIDGE=1` forces the old path;
  `E2E_BRIDGE_SKIP="open,command"` demotes individual kinds, which is how to
  bisect a behaviour change.
- **Request files live under `~/.cache`, never in the vault**: a vault write
  would fire Obsidian's file events on every call and perturb the tests.
- It reproduces CLI output exactly (`=> ` prefixes, `No elements found.`,
  `Error: ...` at rc=0, `Created: Name 1.md` for a taken name, and the CLI's
  promise handling), so callers cannot tell which transport served them.
- **`plugin:reload`/`enable`/`disable` stay on the CLI.** A bridged
  disable+enable pair is not equivalent: it took the sibling fleet-tables suite
  to 43/64, every failure in a feature hanging off editor extensions or
  markdown post-processors. Those 5 launches a run are the price of a reload
  that actually reloads.
- **`app.emulateMobile()` reloads the renderer** and takes the poller with it,
  so on the live target `setMobile()` calls `bridgeExpectReload()` first — otherwise the call
  waits out the full 15s ceiling for a reply that died with the page. This is
  explicit rather than inferred on purpose: an earlier heartbeat-based guess
  could not tell a reloaded renderer from a busy one, and kept declaring a
  working bridge dead. In the sandbox there is no bridge, and a CLI eval whose
  renderer reloads under it may get no reply (cli() would then wait out its
  timeout and retry), so `setMobile()` schedules `emulateMobile(on)` for after
  the eval has replied, skips it when the page is already in that mode, and
  polls for `is-mobile`, layout-ready and the plugin. `emulateMobile(on)` sets
  rather than toggles, so a repeated call can only re-set the same mode.

### 8. Wait for output only the plugin can produce

A `waitFor` predicate must not be satisfiable by the content the test itself
just wrote, or it waits for nothing and the next assertion races the real write.

Two predicates here did exactly that. `serializeItem()` normalises cards to
`- [ ] title`, so that form appears only after a plugin save — but the
predicates looked for plain `gamma` and `## Two`, both in `ACTIONS_CONTENT`
from the start. They passed against the un-archived file, having never waited
for the undo at all. Nothing failed until the bridge made the suite ~30×
faster and the race began to lose.

Ask of every predicate: *could this be true before the action happened?* If
yes, it is not a wait.

### 9. Pin ambient state the tests depend on

The plugin's settings persist to `data.json`, which is **not** tracked in git —
so whatever the last run left there silently decided how the next run behaved.
`resetPluginSettings()` pins all of them at suite start, and `setPluginSetting()`
now restores the value it actually found rather than assuming `!value` (which
flipped an already-true setting to false, permanently, for that machine).

Emulated mobile has the same trap in `workspace-mobile.json`, also untracked: it
is a separate saved layout, restored on every `emulateMobile(true)`. A mobile
test that leaves a board open there decides what the next run's mobile tests
open, so both mobile tests use the shared test board (`createBoard()`), which
every run recreates. Leaving the actions board there — which the end-of-run
sweep deletes — made the next run's mobile view open a missing file. A fresh
sandbox has no `workspace-mobile.json` at all, so both tests also show the test
board explicitly after switching.

### 10. Sweep created files at end of run, not only inline

Setup overwrites (`createNote()` deletes before creating), so a leftover file
never changes what a test sees. What it would change is the *vault*, which is
tracked in git — and an inline delete at the end of a test only runs if the test
got that far. `createNote()` registers every path and the end-of-run sweep
removes them, so a thrown test cannot leak a file into the repo, or into the
next run where `create` would silently turn the leftover into a numbered
duplicate.

`Link Target.md` was leaking exactly this way.

Deletion is deliberately end-of-run rather than per-test: deleting a file the
host leaf is showing can tear the leaf down, which is one source of the
empty-view windows described above.

---

### 11. A reused editor can carry the last note's pending table rewrite

Found in the sibling fleet-tables suite, where the host-note guard caught
another note's table written into `_e2e_host.md`. Obsidian's live-preview
table editor queues a whole-table rewrite on a `setTimeout`, with offsets
into the note it was built for, and dispatches it to the leaf's CodeMirror
view whenever the timer fires. `leaf.openFile()` on a markdown leaf reuses
that view, so a rewrite that fires after the switch lands in the next note at
the old offsets, and the view's save writes it to disk. There is nothing to
poll for: the rewrite is an anonymous timer inside Obsidian. The fix there is
to switch the host leaf through the empty view
(`setViewState({type: "empty"})`, then `openFile`), so every note gets a
fresh editor and a stale rewrite goes to a destroyed one.

This suite does not need it today: no note in the test vault contains a
table, and every switch the suite makes is between the markdown host note and
board views, which never share an editor (a board has no CodeMirror view).
If a fixture ever gets a Markdown table, or the suite starts switching the
host leaf between two Markdown notes, port the empty-view switch from the
sibling's `showInHostLeaf()`.

### 12. Put back every leaf a test opens

`showInHostLeaf()` reuses the first *visible* markdown or board leaf. A test
that opens a note beside the board (new note from card: a split) or in a new
tab (Ctrl-click on a link) leaves a second candidate behind, and a new tab
also hides the board's own tab, so "the visible leaf" is no longer the
board's. Take `leafSnapshot()` before, `restoreLeaves()` in a `finally`
(detaches every leaf the test added and re-activates the one that was
active), and assert on a leaf by its id (`leafShowing()`, `leafView()`), not
on whichever leaf is visible.

The settings window has the same trap in another form: 1.12.7 shows it as a
modal in the main window, but 1.15.1 opens it as a window of its own (a
second BrowserWindow in the same renderer: same `app`, a different
`document`, measured 2026-12-06). So the settings test reaches the tab
through `app.setting.activeTab.containerEl`, never `document.querySelector`,
and closes it with `app.setting.close()` in a `finally`.

### 13. After a page reload, wait for Obsidian's startup snapshot to go

From 1.15 Obsidian covers the app with a picture of the last session while it
starts (`#startup-snapshot`), and swallows every key press until it removes it.
The app underneath can already be ready: `layoutReady` is true and the board is
drawn, and a synthetic Enter still comes back prevented. It failed 2 of 6 full
runs. `waitForMobile()` waits for the snapshot to go; anything else that reloads
the page and then types must too.

## Running code in the page: `evalFn`

Prefer `evalFn` to `evaluate()` for new code:

```ts
const lanes = evalFn(() =>
  [...document.querySelectorAll(".kb-lane-title")].map((t) => t.textContent));
evalFn((title: string, text: string) => { /* ... */ }, laneTitle, "half-typed");
```

It ships a real function to the renderer as source, with JSON args, and
returns its JSON result, typed. The page code is therefore typechecked by
`npm run check:tests` — `app` is declared with the real Obsidian `App` type and
`document` is the DOM's — and needs no string concatenation or `\"` escaping.
Reach Obsidian internals with a narrow cast (`app as unknown as AppInternals`),
not `any`; casts vanish at compile time.

- **The function must not close over anything in the test file.** Only its
  source travels. Pass what it needs as arguments; arguments and the result
  must survive JSON (no elements or functions).
- **Synchronous only.** The eval transport drops a promise that takes real time
  (the bridge reproduces the CLI here), so `evalFn` throws if the function
  returns one. Start async work in one call and poll for its effect with
  `waitUntil()`, as `externalEdit()` and the screenshot capture do.
- **Nested functions work.** tsx/esbuild rewrites them into `__name(fn, "x")`
  calls, which would be a ReferenceError in the page; the wrapper defines a
  pass-through `__name`.
- It uses the bridge's `bridgeEval()`, which takes the code as JSON and never
  goes near a shell. Its CLI fallback escapes everything `sh` treats specially
  inside double quotes (`\`, `"`, `$`, backtick) — unlike `evaluate()`, which
  only escapes `"`, so `evaluate()` code must still avoid `$`, backticks and
  `\"` in strings.

Most of the suite still uses `evaluate()`; it works, and there is no need to
convert it wholesale.

## The host-note guard

After each test, the runner compares `_e2e_host.md` with its content at the
start of the run (the open editor's text when a leaf has it loaded, else the
file on disk). A difference that persists fails that test, names the previous
test too (a write can land late), and puts the note back. PASS/FAIL is printed
after cleanup so a write landing during cleanup still counts. On the live
target the note is a committed file in the maintainer's checkout, so a stray
keystroke into the raised window would otherwise dirty their tree unnoticed.

## Failure artifacts

When a test fails, `test()` captures the renderer **before** `resetUiState()`
tidies it, and prints the path under the FAIL line:

```
~/.cache/obsidian-e2e/minimalist-kanban-vault/failures/<run-timestamp>/<test-slug>.json
~/.cache/obsidian-e2e/minimalist-kanban-vault/failures/<run-timestamp>/<test-slug>.png
```

The JSON holds the error, the active leaf and every leaf (view type, file,
visible), body classes, open `.modal`/`.menu`/`.notice`/`.kb-draft-notice`/
`.kb-undo-toast` (count and trimmed text), the open editors with their values,
the focused element, `document.hasFocus()`, and the visible `.kb-board`'s
outerHTML capped at 20k characters. The PNG is a real screenshot from
Electron's `webContents.capturePage()`, run inside the renderer: it reads the
compositor, so it neither raises the window nor spawns a process. A minimised
window yields an empty image, which is recorded in the JSON instead of
written. The capture never throws; a part that fails records its error in the
file.

These are outside the vault on purpose and are never cleaned up by the suite;
delete old run directories by hand.

## Typechecking the tests

`npm run check:tests` covers everything under `tests/` — both the vitest suites
and the e2e harness. Neither was checked before: vitest and `npx tsx` both strip
types without verifying them, and `tsconfig.check.json` covers only `src/**`.

`obsidian` resolves to the **real** package typings there, not to
`tests/mocks/obsidian.ts`, even though vitest aliases it at runtime. The suites
import from `../src`, so aliasing the module would check the plugin's own source
against the mock and hide real API misuse — the mock's `Menu` has no `Editor`,
`Vault`, or anything else src relies on.

The mock's extra surface is instead declared additively in
`tests/obsidian-mock.d.ts`: the `static instances` arrays, `Menu.findItem`,
`Notice.hidden`, `WorkspaceLeaf.lastViewState` and so on. **A member added to
the mock needs a line there**, or its first use is a type error. Because the
declarations are additive only, a test that typechecks against them still
typechecks against Obsidian proper.

Two things this surfaced that were worth fixing rather than declaring away:

- `new MarkdownView()` — the mock's constructor takes no arguments, the real one
  takes a leaf. The tests now pass the leaf, which the mock ignores.
- Predicates narrowing `menu.items` to the *mock's* `MenuItem` class while the
  array is typed with the real one. They now narrow to the real (augmented)
  type, which is what the array actually holds.

## Coverage

`npm run test:coverage` is vitest's v8 coverage of `src/` (`.ts` and
`.svelte`), to the gitignored `coverage/`. Bear in mind that the unit suite
runs against mocked Obsidian and SortableJS: a covered line there was run
against the mock, not the app.

It is also a ratchet: `coverage.thresholds` in `vitest.config.mts` holds the
global totals just under what the suite measured (lines 94, statements 93,
branches 85, functions 89), and `npm run test:coverage` exits non-zero below
any of them. Raise them when coverage rises. `npm test`, and so the verify
gate, collects no coverage and does not check them.

`npm run test:e2e:coverage` (`scripts/e2e-coverage.mjs`, sandbox only) builds
`main.js` unminified with an inline sourcemap (`node esbuild.config.mjs
coverage`), runs the suite with `E2E_COVERAGE` set, and rebuilds the
production `main.js` afterwards whatever happened. With `E2E_COVERAGE` the
suite starts V8 precise coverage through the webContents' debugger before it
reloads the plugin, and writes the plugin scripts' counts at the end; the
script maps them back to `src/` (the `.svelte` files through esbuild-svelte's
maps) with `ast-v8-to-istanbul`, the converter `@vitest/coverage-v8` uses.
Each plugin reload, and the window reload `app.emulateMobile()` does, leaves
a script instance behind; their counts are merged. An instance from before a
window reload has lost its source, so its wrapper offset is taken from one
that has it. `E2E=<filter>` passes through, and `-- --report-only` re-maps the
last run without running it.

After `npm run test:coverage`, it also writes unit + e2e combined to
`coverage/combined/`. That one is indicative: the two builds compile the
source differently (vite-plugin-svelte versus esbuild-svelte), so their
statement and function maps do not line up and a file's totals are a union of
both. Use the lines column there. The Android suite has no coverage.

## Running a single e2e test

```bash
E2E="renders 3 lanes" npm run test:e2e
E2E="link suggest" npm run test:e2e
```

Case-insensitive substring of the test name. Everything else is skipped and the
summary reports the skip count. A full sandbox run is ~45s (~2 minutes live);
one test is a few seconds, sandbox startup included.

**Every test passes on its own.** All 42 were verified individually, not
inferred (last on 2026-12-06, each in its own sandbox) — if one only passes as
part of a full run, that is a bug in the test.

## Every test sets up its own state

The suite used to share one board across the whole run. That was convenient and
wrong: a test's meaning depended on which tests had run before it. `toggle back
restores board` asserted 4 lanes only because an earlier test added one; the
archive tests asserted against `## Renamed`, a lane title a *third* test set;
`checkbox` expected 4 cards because `duplicate card` had made one. None could be
run — or read — in isolation, and one early failure cascaded through the group.

The rules now:

- **Build what you need.** Call `createBoard()`, `setupDragBoard()` or
  `setupActionsBoard()` at the top of the test. They are unconditional;
  `createNote()` deletes before creating, so setup doubles as teardown of
  whatever the last test left. Never assume a board is already open — the two
  `link suggest:` tests drive the *"Write tests"* card and so need
  `createBoard()` even though their subject is a different note.
- **Restore global state in a `finally`.** Plugin settings and mobile emulation
  are process-wide. `showCheckboxes` and `showArchive` were switched on by one
  test and off by a *later* one, so running either alone left the plugin
  misconfigured for everything after. Use `setPluginSetting()`, which returns a
  restore function, and call it in a `finally` so a failed assertion cannot
  leak the setting.
- **Assert against your own setup**, never against a value an earlier test
  produced. If an assertion needs a duplicated card or an archived one, do the
  duplicating or archiving in that test.
- Files do not need per-test deletion: setup overwrites, and the end-of-run
  sweep clears the vault. Deleting mid-run risks tearing down the leaf.

### Grouping

Tests that assert several things about the *same unmutated* board are one test,
not several — otherwise each would rebuild the same board to check one line.
`board renders lanes, titles and cards, and round-trips to file` is five former
tests. Likewise, steps that are only meaningful in sequence are one test:
toggling to markdown and back is a round trip, and the archive lifecycle
(archive, undo, re-archive, restore) is one flow.

That took the suite from 29 tests to 23 — and made it *faster* (to ~2m50s at
the time, before the bridge), since the merges removed board rebuilds that
bought nothing.
