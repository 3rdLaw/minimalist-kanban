# Mobile layout notes

## Virtual keyboard handling (Android)

On Android, when the virtual keyboard opens, `window.innerHeight` and `visualViewport.height` do **not** change — the keyboard overlays the content at the native layer. Obsidian internally resizes `.view-content` (e.g. 805px → 454px) through its own native bridge, but this resize can break standard CSS layout approaches.

### What failed

- **`display: flex` on `.view-content`** with `flex: 1 1 0` on the board. Obsidian may override the `display` property during keyboard-triggered relayout, causing the board to collapse to ~64px instead of filling the resized container.

- **`overflow: hidden`** on `.view-content`. This creates a scroll container, and the browser will implicitly set `scrollTop` on it to bring the focused input into view — pushing all board content out of the viewport. (Measured later in the emulator, Obsidian 1.15.1 on WebView 133: putting `overflow: hidden` back, with the `focusin` reset below blocked too, no longer moves anything when the add-card box under a 25-card list is focused. The rule stays `clip`, which is never worse, but this failure no longer reproduces; removing the board's absolute positioning still does, which is what the Android suite's `MOBILE_MUTATION=no-absolute` shows.)

- **Viewport-based CSS** (`100vh`, `100dvh`, percentage heights). The viewport APIs don't reflect the keyboard state on Obsidian Android, so these units remain at full-screen values even when the keyboard is covering half the screen.

### What works

These rules live in `styles.css`, scoped to `.is-mobile`. `.view-content` is the view's `contentEl`, which `KanbanView` classes `.kb-view`, so the selectors there read `.kb-view` / `.kb-board`.

- **Absolute positioning.** `.view-content` gets `position: relative`, and `.kb-board` gets `position: absolute; top:0; left:0; right:0; bottom:0`. This fills the container reliably regardless of what `display` value Obsidian sets during the relayout.

- **`overflow: clip`** (not `hidden`) on `.view-content`. Clips overflow identically to `hidden` but does **not** create a scroll container, so the browser cannot implicitly scroll it.

- **JS `focusin` handler** that walks up the DOM from `.kb-view` and resets `scrollTop = 0` on ancestor elements, once on the next animation frame and again after 120ms (`Board.svelte`). Catches any residual browser scroll behavior that `overflow: clip` doesn't prevent.

### Key observations

- `window.innerHeight`, `visualViewport.height`, and `screen.height` all remain unchanged when the keyboard is open
- Obsidian resizes `.view-content` internally (via its Capacitor/native bridge), not through viewport mechanics
- The `VirtualKeyboard` API (`navigator.virtualKeyboard`) is available in Obsidian's Android WebView but was not needed for this fix
- Desktop mobile emulation (`app.emulateMobile(true)`) does **not** replicate the keyboard resize behavior. The real Android app in an emulator does (`npm run test:mobile`, [MOBILE-E2E.md](MOBILE-E2E.md)): verify keyboard and touch changes there. A physical phone is still needed for iOS and for anything device-specific (a particular keyboard's height, a newer WebView than the emulator image's)

### Phone-specific padding

On phones, Obsidian renders floating navigation icons at the bottom of the viewport (`.mobile-navbar`). `.is-phone .kb-board` has `padding-bottom: 64px` to keep lane content above them. Measured on the emulator (Obsidian 1.15.1, Pixel 6 size, keyboard down): the navbar's top is at y=841 CSS px and the add-card box under a full list ends at y=838, so the clearance is 3px. Without the padding the box ends at y=886, under the navbar, and its taps land on the navbar's buttons (the Android suite checks this; `MOBILE_MUTATION=no-phone-padding` proves it can fail).

## Reading the keyboard height

The viewport APIs never report the keyboard, but Obsidian does: it publishes the soft-keyboard height on the root element as the CSS custom property `--keyboard-height`, and caps its own UI with `body.is-mobile .app-container { max-height: calc(100vh - var(--keyboard-height)) }`. Measured on an Android phone: keyboard down, `--keyboard-height: 0px` and `visualViewport.height` 923; keyboard up, `--keyboard-height: 378.2875px` and `visualViewport.height` still 923.

- Anything **inside** `.app-container` (the board included) already sits in a container Obsidian has shrunk, which is why filling that container with absolute positioning is the right fix above.
- Anything mounted **outside** it is not shrunk. `.modal-container` is a direct child of `<body>`, so a modal keeps full-screen geometry and the keyboard covers it. For UI like that, read `--keyboard-height` from `document.documentElement` and watch the root element's `style` attribute with a `MutationObserver` to learn when it changes.
- The value is fractional, so parse it as a float. Obsidian animates it rather than stepping it, so a single read on one mutation can catch an intermediate frame; react to every mutation.

The plugin has no modals today; this matters as soon as it gets one.

## Sync landing while you type

An external change to an open board (usually an Obsidian Sync pull) updates it in place when the lanes are unchanged, so a half-typed card and the keyboard survive; see design constraint 7 in [ARCHITECTURE.md](ARCHITECTURE.md). When triaging a report of lost typing on mobile, ask which of these happened:

- **Typing continued uninterrupted:** the in-place update worked.
- **Keyboard closed and a notice appeared** (`.kb-draft-notice`, with Copy and Dismiss): a remount, which is expected when the lanes changed, or when SortableJS still thinks a drag is in progress (`KanbanView.setViewData` remounts while `Sortable.dragged` or `Sortable.active` is set). On Android a scroll that starts on a card cannot cause this: measured in the emulator, such a swipe ends in exactly one `pointercancel` and no `pointerup`, and SortableJS ends the gesture on that `pointercancel`, so `Sortable.dragged` is null afterwards and an external change updates the board in place. The reason is that SortableJS turns off native drag and drop on Chrome for Android (`supportDraggable` excludes it), and without native drag and drop it listens for `pointercancel`. With native drag and drop, as on desktop Chromium, it does not, which is the case the desktop e2e test "a cancelled touch on a card does not force a remount" models.
- **Text vanished with no notice:** a real bug.
