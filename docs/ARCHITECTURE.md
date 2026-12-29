# minimalist-kanban

Minimalist markdown-backed Kanban boards for Obsidian.

Cards are stored as standard Markdown list items under `## ` headings, so boards remain readable and editable as plain text. The plugin registers a custom view type that renders the Markdown as a drag-and-drop board UI.

## Architecture

```
Obsidian loads the plugin
 └─ main.ts (Plugin subclass)
     ├─ Registers KanbanView for the "kanban-board" view type
     ├─ Patches WorkspaceLeaf.setViewState to auto-redirect .md files
     │   that have `kanban-plugin: board` frontmatter
     └─ Registers settings tab and commands

When a kanban file is opened:
 WorkspaceLeaf → KanbanView (extends TextFileView)
   ├─ setViewData()  → parser.ts parseBoard()  → Board data model
   │                    (on an external change: reconcile.ts, then update in place)
   ├─ getViewData()  → parser.ts serializeBoard() → Markdown string
   └─ renderBoard()  → mounts Board.svelte
        ├─ Board.svelte  – manages lanes array, lane-level Sortable, events
        │   └─ Lane.svelte (×N)  – item-level Sortable, add/edit cards
        │       └─ Item.svelte (×N)  – inline edit, checkbox toggle, context menu
        └─ sortable.ts – indirection layer for SortableJS (testability)
```

Data flows one way: user action → callback prop (`onItemAdd`, `onLaneMove`, …) → Board handler → mutate `board` → `save()` → `onChange` callback → `KanbanView.requestSave()` → `TextFileView` writes Markdown to disk.

`requestSave()` is debounced by 2s. When the app goes to the background (Capacitor's `pause` on Android, or `visibilitychange` to `hidden`), the plugin saves every open board with a change still waiting for it at once, because Android may kill a background app before the debounce runs out; see [MOBILE.md](MOBILE.md), "Saving when the app goes to the background".

Changes from outside the view — Obsidian Sync, another device, another pane editing the same file — come back in through `setViewData(data, false)`. See design constraint 7.

### Frontmatter convention

A file is treated as a kanban board when its YAML frontmatter contains:

```yaml
---
kanban-plugin: board
---
```

The plugin intercepts `setViewState` on all workspace leaves so that opening such a file automatically uses the kanban view instead of the default Markdown editor.

## File overview

### Source (`src/`)

| File | Purpose |
|---|---|
| `main.ts` | Plugin entry point. Registers view, commands ("Add card", "Create new kanban board", "Toggle kanban/Markdown view"), settings tab, "Add card" in the phone's home screen icon menu (`app.mobileQuickActions`, internal, used only if there), the saving of a card from the dialog (constraint 9), the switch button in the view header, the reload of settings another device synced, the `setViewState` monkey-patch for auto-redirect, and the save of pending board changes when the app goes to the background. |
| `KanbanView.ts` | `TextFileView` subclass. Bridges Obsidian's file I/O with the Svelte component tree. Calls `parseBoard`/`serializeBoard` and mounts `Board.svelte`; on an external change, updates the mounted board in place or remounts, and hands back any uncommitted text a remount destroyed. |
| `blocks.ts` | The one reader of Markdown blocks. Goes through a file line by line and says what each line is: a card, more of a card, a list name, a rule, a comment, inside another block (code, math, HTML, a numbered item), or text. It follows Obsidian's metadata cache, measured in 1.15.1 and 1.16.2; the few exceptions, all lines straight under a card that would be unseen in it, are in its comments. A card owns every line indented to its text, so a block that opens in a card ends with it. `%%` comments follow reading view, not the editor's highlighting, which pairs every `%%` in the file. E2e tests compare it with the running Obsidian. |
| `parser.ts` | Pure-function Markdown ↔ Board serialization, on top of `blocks.ts`. Lists are `## ` headings, cards are `- ` items (with an optional one-character task status, kept as written), and the archive is a rule (`---` or `***`) followed by `## Archive`, to the end of the file. Everything else is kept in blocks anchored to the card before them, so notes are not moved past later cards; the blank lines that end a list belong to the list, and those at the end of the file to the file. All line endings become LF. Card text is written indented, so nothing in it can be read as structure. The serializer reads what it writes (`BoardWriter`): where a neighbour has changed how a block would be read, it adds what keeps them apart: the closer of an open block, a blank line, or an empty comment (`<!-- -->`) before an indented code block under a card and before a list named "Archive" under a rule. |
| `addCard.ts` | The "Add card" command's logic without Obsidian: the lists of all boards, which one the dialog starts on, and adding a card to a board or to a board's Markdown. |
| `AddCardModal.ts` | The "Add card" dialog. |
| `NewBoardModal.ts` | The dialog for a new board's name and folder. |
| `Picker.ts` | The searchable list both dialogs open, for a list or a folder. |
| `otherText.ts` | Splits the opaque blocks of a lane, the preamble or the archive into entries to show, by the same reader (`blocks.ts`), and removes entries (returning an undo) without changing how the text after them is read. |
| `OtherText.svelte` | The "Other text (n)" line and its entries, each with a remove button. |
| `reconcile.ts` | `reconcileIds()`: carries ids from the board on screen onto a freshly parsed one, by equality only, so an external change can update the mounted component in place. See design constraint 7. |
| `editors.ts` | The board's registry of open inline editors (card text, list name), provided through Svelte context, so that `KanbanView.onClose()` can commit them on purpose instead of relying on the blur a closing view may or may not cause. |
| `emptyEdit.ts` | The Notice that says why a cleared card or list name shows its old text again. Shown a moment after the blur and cancelled on unmount, since removing a focused input blurs it too. |
| `cardDrag.ts` | Marks a card whose SortableJS drag just started or ended, so that the click a drag can end in (on Chrome for Android, where SortableJS's own guard is off) does not open the card's editor. |
| `followKeyboard.ts` | On a phone, keeps the card editor or the add-card box in view while Obsidian resizes the view for the keyboard (a `ResizeObserver` on its list). |
| `paths.ts` | `availablePath()`: the first free `name.md`, `name 1.md`, ... in a folder, compared without case, for new boards and notes made from cards; `boardNameProblem()`: why a new board cannot have a name. |
| `types.ts` | TypeScript interfaces: `Board`, `Lane`, `Item`, plus `generateId()`. |
| `settings.ts` | `KBSettings` interface, defaults, and `PluginSettingTab` implementation. Four settings: show checkboxes, enter-key behavior, prepend new cards, show archive list. |
| `sortable.ts` | Thin wrapper (`getSortable()`) that returns either the real SortableJS constructor or a test mock injected via `window.__TEST_SORTABLE__`. |
| `Board.svelte` | Top-level Svelte component. Owns the `board` data, creates a lane-level SortableJS instance for drag-reordering lanes, and dispatches `onChange` to persist changes. Handles all lane/item events and the card context menu (edit, duplicate, move, archive, delete, new note from card), and draws the undo toast for a delete or archive at the bottom of the view. |
| `Lane.svelte` | Renders a single lane: title (inline-editable), item list, and a footer textarea for adding cards. Creates an item-level SortableJS instance with `group: "kb-items"` for cross-lane drag-and-drop. Undoes SortableJS DOM mutations in `onEnd` so Svelte stays in control of the DOM. |
| `Item.svelte` | Renders a single card. Inline title editing (a click anywhere on the card that is not on its own control, a link, or the end of a drag), optional checkbox, and a three-dot context menu button. |
| `svelte-shims.d.ts` | Ambient type declarations so TypeScript accepts `.svelte` imports. |

### Build & config

| File | Purpose |
|---|---|
| `esbuild.config.mjs` | Build script using esbuild + `esbuild-svelte`. Bundles `src/main.ts` → `main.js` (CJS, es2018 target). Externalizes `obsidian`, `electron`, CodeMirror, and Node builtins. |
| `manifest.json` | Obsidian plugin manifest. |
| `version-bump.mjs` | Run by npm's `version` lifecycle script (`npm version <patch\|minor\|major>`). Copies the new version into `manifest.json` and appends a `versions.json` entry. From `obsidianmd/obsidian-sample-plugin`, adapted to write 2-space JSON instead of tabs. |
| `versions.json` | Maps each released plugin version to the `minAppVersion` it requires, so Obsidian installations older than the current minimum are offered the newest version they can run. |
| `styles.css` | Plugin stylesheet, loaded by Obsidian automatically. |
| `tsconfig.json` | TypeScript configuration. |
| `tsconfig.check.json` | Config for `npm run check` (svelte-check). Adds `checkJs` over the `.svelte` files, whose scripts are plain JavaScript and would otherwise call the Obsidian API unchecked. `noImplicitAny` is off because the components' props are untyped. |
| `package.json` | Dependencies and scripts. |

### Tests (`tests/`)

| File | Purpose |
|---|---|
| `setup.ts` | Vitest setup: loads `@testing-library/jest-dom` matchers, injects `SortableMock` via `window.__TEST_SORTABLE__`, stubs Obsidian's DOM helpers (`empty`, `addClass`, `createEl`/`createDiv`/`createSpan` on `Node`, the global `createFragment`, `setCssProps`), resets mock state between tests. |
| `parser.test.ts` | `parseBoard`/`serializeBoard`: frontmatter, lanes, items, checkboxes, multi-line cards, archive, round-trip fidelity, structure-injection resistance (cards containing `---`/`## `), and content preservation (user frontmatter, preamble, code fences, multiline comments, unrecognized lines). |
| `parser-properties.test.ts` | The parser's two invariants, asserted over a corpus of adversarial documents and 300 seeded fuzz documents: one save is a fixed point and does not change the board, and any line not recognized as board syntax is re-emitted byte-for-byte. |
| `board-edits.test.ts` | Every edit a board can make (add, edit, delete, move, archive, rename, remove other text), on 4,000 seeded boards full of other text: saved and read back, the file must be the board that was in memory, with every word still in it and shown. `FUZZ_BOARDS` and `FUZZ_SEED` run more or other boards; do that after changing `blocks.ts`. |
| `item.test.ts` | `Item.svelte`: rendering, inline editing, keyboard handling, checkbox toggle, enter/shift+enter behavior with settings, link-suggest cleanup on unmount. |
| `lane.test.ts` | `Lane.svelte`: rendering, adding items, lane title editing, context menu, SortableJS initialization and configuration. |
| `board.test.ts` | `Board.svelte`: adding lanes/items, deleting, renaming, moving lanes, card context menu actions (duplicate, move to top/bottom, move to list, archive), drag-and-drop via SortableJS `onEnd` simulation, new note from card, per-action undo toasts. |
| `link-suggest.test.ts` | `LinkSuggest`: trigger detection, file/heading search, keyboard navigation, acceptance, lifecycle. |
| `main.test.ts` | `main.ts`: the `setViewState` redirect patch (and its uninstall), `checkIsKanban` cache/content fallback, view toggling, board creation (default folder, name collisions), settings persistence and reload after a sync, toolbar button injection, saving pending board changes (and only those) when the app goes to the background. |
| `kanban-view.test.ts` | `KanbanView`: parse → render → serialize round-trip through the view, frontmatter preservation, `onChange` → `requestSave` wiring, clear/close lifecycle (closing commits an open card or list-name edit and reports nothing; `clear()` and a half-typed add-card box still hand text back), live settings updates, and external changes — in-place updates that keep focused inputs, remounts, the draft-rescue Notice, menus and undo toasts retired, a replaced component's `onChange` ignored. |
| `reconcile.test.ts` | `reconcileIds`: which ids carry over for each kind of change, extra-block anchors, duplicate titles, and that reconciling never changes the serialized board. |
| `add-card.test.ts` | "Add card": the list the dialog starts on, the dialog itself, the three ways of saving, and the home screen action. |
| `other-text.test.ts` | `otherText.ts`: what is listed, removal and undo, and that the rest of the file stays as it was. |
| `styles.test.ts` | `styles.css` rules whose absence is a bug and that jsdom cannot see applied (a code block's copy button hidden in cards). |
| `settings.test.ts` | `KBSettingTab`: toggle rendering, initial values, change handlers persisting via `saveSettings`. |
| `mocks/obsidian.ts` | Mock for the `obsidian` module. Provides `Menu`, `MenuItem`, `Platform`, `TFile`, `WorkspaceLeaf`, `Setting`, and stubbed workspace/vault/fileManager objects. |
| `mocks/sortablejs.ts` | Mock for SortableJS. Records constructor calls in a static `instances` array so tests can inspect options and simulate `onEnd` callbacks. |

### Vitest configuration (`vitest.config.mts`)

| Setting | Why |
|---|---|
| `@sveltejs/vite-plugin-svelte` with `generate: "dom"` | Compile Svelte components for DOM (not SSR) so lifecycle hooks like `onMount` actually execute. |
| `resolve.conditions: ["browser"]` | Forces Vite to resolve the `svelte` package's `"browser"` export condition, which gives the real DOM runtime. Without this, Svelte's default export is the SSR runtime where `onMount` is a no-op. |
| `resolve.alias: { obsidian → tests/mocks/obsidian.ts }` | Redirects all `import ... from "obsidian"` to the mock, since the real Obsidian API isn't available outside the app. |
| `environment: "jsdom"` | Provides `document`, `window`, etc. for Svelte DOM rendering. |
| `setupFiles: ["./tests/setup.ts"]` | Registers jest-dom matchers and injects the SortableJS mock before each test file. |

## Design constraints

1. **Markdown is the source of truth.** The board is serialized to/from plain Markdown via `parser.ts`. No proprietary JSON blobs — the file is readable in any text editor.

2. **SortableJS owns drag-and-drop, Svelte owns the DOM.** SortableJS mutates the DOM during drags. The `onEnd` handler in `Lane.svelte` reverses those mutations, then updates the Svelte data model, which triggers a clean re-render. This avoids DOM state desynchronization.

3. **No runtime dependencies on Obsidian in tests.** The `obsidian` module is aliased to a mock at the Vite config level. The `sortablejs` mock is injected via `globalThis` and a thin wrapper (`sortable.ts`).

4. **Svelte 5 in legacy (non-runes) mode, with plain JS in components.** `.svelte` files use plain JavaScript `<script>` blocks (no `lang="ts"`), keeping the Svelte compiler path simple. TypeScript is used in all `.ts` files. Components still declare props with `export let`, which Svelte 5 supports; they were not rewritten to runes. The one exception is `reactive.svelte.ts`, whose `.svelte.ts` extension makes `$state` available — `KanbanView` needs it to push settings changes into the mounted board now that `component.$set()` is gone.

5. **Parent–child communication by callback props.** Components take `onEdit`/`onLaneMove`/… function props rather than `createEventDispatcher` plus `on:` listeners. Handlers receive the payload object directly instead of a `CustomEvent` with a `.detail`.

6. **Single-file bundle.** esbuild produces one `main.js` file with CSS injected inline by the Svelte compiler (`css: "injected"`). No separate CSS extraction step.

7. **External changes update in place when they can, and never lose typed text.** When the file changes underneath an open board (a Sync pull, most often), Obsidian calls `setViewData(data, false)`. Remounting the component there would destroy whatever the user is typing, and close the mobile keyboard. Instead `reconcileIds()` carries ids across — lanes keep theirs only if the whole sequence of lane titles is unchanged, and a lane's cards (or the archive's) only if that whole sequence is unchanged — and if the lanes matched, the new board is assigned into the mounted component, whose keyed `{#each}` blocks then keep every unchanged lane and card. Nothing is matched by similarity, and ids never reach the Markdown, so this decides which components survive, never what is saved. It remounts instead when the lanes differ, a SortableJS drag is in progress (`Sortable.dragged`/`active`), or a file is being opened (`clear`).

   Either way the board must not act on objects it no longer shows: an external update hides any open card menu and the undo toast (both close over the previous board's objects), and `onChange` ignores a component that has been replaced — removing a focused input blurs it, which would otherwise commit the old board over the change. Any input text the update or a teardown destroyed is handed back in a Notice that only its Dismiss button closes. Closing the view is the exception for the editors that commit on blur (a card's text, a list's name): `onClose()` commits them through the board's editor registry (`editors.ts`) and writes the result before the next view reads the file, so that text is saved and not reported. Only text that would not have been committed (a half-typed add-card box) is handed back. `clear()` cannot do the same: Obsidian calls it from inside `save()`, after the text to write was taken, so there an open editor is handed back too.

   An edit still waiting to be saved is merged into the changed file by Obsidian, before it calls `setViewData()`. It finds the edit by comparing the board's text with the file's as last read (`lastSavedData`, not in its API), so everything the board merely writes differently (`- a` as `- [ ] a`) would count as an edit and overwrite the other change. `KanbanView.alignMergeBase()` therefore replaces that text with the same file as the board would write it, before the first edit and after each merge. It must never be the merged text: `save()` skips a text equal to it, and the edit would not be written. A side effect: an edit undone before it was saved leaves the file as it was.

8. **No text in the file is hidden.** Every line with text is a list name, part of a card, or shown as "Other text" (`otherText.ts`). The exceptions are the frontmatter, the old Kanban plugin's `%% kanban:settings` block, the empty comments (`<!-- -->`) that keep two blocks apart, and the archive while "Show archive list" is off. Other text is not drawn between the cards, because SortableJS counts the elements there. A new kind of line the parser keeps in an `extra` block needs nothing more; a line the parser drops would break this.

9. **A card added by the command goes through whichever copy of the board is current.** An open board can hold a change that is not in the file for 2s, so the card is added to that component (`Board.addCard`) and saved at once. An open Markdown editor is saved first, then the file is changed with `vault.process`, as it is when the board is not open. If the list is gone, nothing is written.

## Libraries

| Library | Why |
|---|---|
| **Svelte 5** | Compiles to vanilla JS with a small signal-based runtime. Note that the Svelte 5 runtime is meaningfully larger than Svelte 4's compiled output at this project's size — the production bundle grew from ~83 KB to ~135 KB on the Svelte 4 → 5 upgrade. |
| **SortableJS** | Battle-tested drag-and-drop library that handles touch devices, animation, and cross-list moves. |
| **monkey-around** | Community-standard helper for patching Obsidian methods (`WorkspaceLeaf.setViewState`). Unlike a hand-rolled save/restore, it chains correctly when multiple plugins patch the same method and unload in any order. |
| **esbuild + esbuild-svelte** | Fast bundler. Matches the Obsidian plugin ecosystem's standard build toolchain. |
| **Vitest** | Fast, Vite-native test runner. Shares the same Svelte/Vite transform pipeline used by the project. |
| **@testing-library/svelte v5** | Component testing utilities. Renders components into jsdom and provides `fireEvent`/`waitFor` helpers. |
| **jsdom** | DOM implementation for Node.js, required by @testing-library. |

## Running tests

```bash
# Install dependencies
npm install

# Run all tests
npm test

# Run tests in watch mode
npm run test:watch

# Run with coverage (v8 provider)
npm run test:coverage

# Run a specific test file
npx vitest run tests/parser.test.ts
```

All tests run in jsdom with mocked Obsidian API and SortableJS.

### E2E tests

E2E tests drive a live Obsidian instance via the [Obsidian CLI](https://obsidian.md/help/Extending+Obsidian/Obsidian+CLI) (requires Obsidian 1.12+). They verify that the plugin loads, renders boards, round-trips file content, and handles drag-and-drop, context-menu actions, the archive flow, undo toasts, and external changes to an open board inside the real app.

The test vault is committed to the repo at `tests/e2e/minimalist-kanban-vault/` (only per-machine state — `workspace*.json`, `graph.json`, and the `plugins/` symlink — is gitignored). Its directory basename is the vault name the CLI addresses.

**One-time setup:**

```bash
# Build the plugin and symlink it into the vault
./tests/e2e/setup.sh

# Register the vault with Obsidian (vault switcher → Open folder as vault)
# Point it to: tests/e2e/minimalist-kanban-vault/

# Disable restricted mode and enable the "Minimalist Kanban" plugin, or via CLI:
obsidian vault=minimalist-kanban-vault plugins:restrict off
obsidian vault=minimalist-kanban-vault plugin:enable id=minimalist-kanban
```

**Running:**

```bash
# Obsidian must be running
npm run test:e2e
```

The e2e tests use `npx tsx` to run a plain Node script that calls the Obsidian CLI via `child_process.execSync`. By default it starts its own headless Obsidian (a pinned version, on a copy of the test vault) and talks to it through that build's socket CLI; the full suite runs in about 45 seconds. Against the developer's running Obsidian (`npm run test:e2e:live`) most calls go through an in-renderer bridge instead, and a run takes about 2 minutes. See TESTING.md. The test vault name defaults to `minimalist-kanban-vault` and can be overridden with the `OBSIDIAN_E2E_VAULT` environment variable. Drag-and-drop is simulated with staged synthetic events (pointerdown → dragstart → dragover → drop) because SortableJS uses native HTML5 DnD in Electron; see `synthDrag` in `sanity.e2e.ts`. The `%%` comment test compares the list items Obsidian's metadata cache finds in plain notes with the cards `parseBoard` reads from the same text, so a newer Obsidian (`E2E_OBSIDIAN_VERSION`) that reads `%%` differently fails it.

## Building the plugin

```bash
# Development build (with watch mode and inline source maps)
npm run dev

# Production build (minified, no source maps)
npm run build
```

Both produce `main.js` in the project root.

## Installing in Obsidian

To try the plugin locally in Obsidian, follow the [Obsidian plugin development guide](https://docs.obsidian.md/Plugins/Getting+started/Build+a+plugin):

1. Build the plugin: `npm run build`
2. Create a folder in your vault's `.obsidian/plugins/` directory named `minimalist-kanban`
3. Copy `main.js`, `manifest.json`, and `styles.css` into that folder
4. In Obsidian, go to Settings → Community plugins → enable "Minimalist Kanban"
5. Use the command palette: "Create new kanban board"
