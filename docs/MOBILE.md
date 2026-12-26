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

### Landscape

In landscape on a phone (emulator, Obsidian 1.15.1: screen 412 CSS px tall, Gboard 261px) Obsidian caps `.app-container` at 151px with the keyboard up, but the board's `.view-content` only shrinks from 336px to 273px, so its lower part stays under the keyboard; a Markdown note's `.view-content` follows the leaf. Why the board's does not is not established. Blocking the `focusin` scroll reset below, `overflow: hidden`, and `min-height: 0` on the view each changed nothing (tried in an exploratory pass). What brings an input above the keyboard there is `scrollIntoView({ block: "nearest" })`, which scrolls the leaf: the card editor and the add-card box both do it whenever their list resizes while they have focus (`followKeyboard.ts`; Android test 31). The side effect is that the lists slide up under Obsidian's floating view header while the keyboard is up.

### Phone-specific padding

On phones, Obsidian floats a navigation bar over the bottom of the view. `.is-phone .kb-board` pads its bottom by `max(64px, var(--kb-nav-space))` to keep lane content above it. `--kb-nav-space` (on `.kb-view`) is how far up the bar reaches, computed from the variables Obsidian places the bar by: `--navbar-bottom-offset` (which includes the bottom safe-area inset, and so the keyboard while it is up: `--keyboard-height` is subtracted) plus `--navbar-height`. Before Obsidian 1.12, which has neither variable, it is 64px.

It used to be a fixed 64px. That left 3px of clearance on 1.15.1, and none on 1.16, whose native bar on Android ("Native interface", on by default) is 64px tall rather than 52px and sits 16px above the inset. Measured on the emulator (Pixel 6 size, 915px high, 24px inset, keyboard down):

| Obsidian | Bar top | Add-card box ended at, with 64px | Padding now | Ends at now |
|---|---|---|---|---|
| 1.15.1 | 841 | 838 | 76px | 826 |
| 1.16.2 | 810 | 838 (all of it under the bar) | 104px | 798 |

`--view-bottom-spacing` looks like the variable to use and is not: it is the inset plus the bar's height, without the gap under the bar, so 88px of the 104px on 1.16.2. iOS's native bar has not been measured. The native bar is not in the page (`elementFromPoint` finds the board under it), so the Android suite finds it through UiAutomator (`navigationBar()` in `helpers.ts`); `MOBILE_MUTATION=no-phone-padding` proves the test can fail.

### The undo toast

The undo toast (Delete or Archive, then Undo for 7s) is drawn by the board inside its own view (`.kb-toast-region`), not as an Obsidian `Notice`: on a phone Obsidian puts notices at the top of the screen, over the floating view header, so its title and buttons were covered for the toast's 7s (Android pass, round 2). The toast sits 16px above the bottom of the view, plus `--kb-nav-space` on phones (above). One might expect that to go negative with the keyboard up; measured on Obsidian 1.15.1 it does not, because the bottom safe-area inset then equals the keyboard height, so it stays 52px (the navigation bar's height, though the bar is hidden) and the toast sits 68px above the keyboard in portrait (toast 455–511, keyboard top 579 on a 915px-high screen). The `max(..., 0px)` stays as a guard. In landscape the view does not shrink as far as the keyboard (above): with a 261px keyboard on a 412px-high screen the view ended at 349, the keyboard top at 151, so a toast shown with the keyboard up there is under the keyboard and cannot be tapped until Back hides it, as is the add box being typed into. Deletes come from a menu, and tapping ⋮ dismisses the keyboard, so a toast normally appears with the keyboard down. (Up to 0.12.5 it used `--view-bottom-spacing`, which gives the same place on 1.15.1 but left it touching the bar on 1.16.)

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

## Saving when the app goes to the background

Android may kill an app in the background at any time. The board saves through `requestSave()`, which Obsidian debounces by 2s, so a change made just before the user switches away is the one at risk. The plugin listens on the main window's document for Capacitor's `pause` event, which the Android app dispatches as it leaves the foreground, and for `visibilitychange`; on `pause`, and on `visibilitychange` reporting `hidden`, it saves every open board that has a change still waiting for the debounce (`KanbanBoardPlugin.saveBoardsNow()` → `KanbanView.saveNow()`). That is the same `TextFileView.save()` the debounce would run, so it writes the same text; a board with nothing pending is not written, and when the debounce later runs out `save()` finds nothing new. Home gives both events, `pause` first; the `save()` on `pause` clears the board's pending flag before it writes, so the `visibilitychange` that follows writes nothing. On desktop `pause` never fires; `visibilitychange` fires on minimising or switching away, saves a little earlier there and has no other effect.

Measured in the emulator (Obsidian 1.15.1, WebView 133, 66 Home presses), pressing Home gives, in order:

1. `pause` on `document` (Capacitor's, from the Activity's `onPause`), as Home is pressed.
2. 450-1100ms later, within 200ms of each other and in either order: `visibilitychange` (`hidden`), and a `blur` on `window` that Obsidian dispatches itself from Capacitor's `appStateChange` (`onStop`).
3. No `pagehide` and no `freeze`. Timers keep running in the background, throttled to about once a second.

With the handler on `visibilitychange` only, its write started 1-56ms after `visibilitychange` and took 6-350ms.

Timed later from the moment the Home key was sent (5 Home presses on each of two images, a probe listening on the same document the plugin registers on): on the default image (Android 16, WebView 133) `pause` came at 641-744ms and `visibilitychange` at 1102-1387ms, 438-643ms after `pause`; on an Android 17 / WebView 145 image `pause` came at 652-706ms and `visibilitychange` at 1809-1973ms, 1103-1319ms after it. The save on `pause` started in the same millisecond as the event and its write took 2-22ms.

Obsidian 1.15.1 itself saves, on that `appStateChange`, every text view that is `dirty`, which includes a board with a pending `requestSave()`. Older versions do less (read from the app bundles, which carry the mobile code): 1.7.4 and 1.12.7 save only views whose `data` differs from what was last saved, which a board's pending change never does (its `data` is only updated by `save()`), and 1.6.2 and older save nothing on going to the background. So on 1.15 this handler writes at about the moment Obsidian would, and the device tests pass without it too; on the older versions that `minAppVersion` 1.3.5 allows, it is the only thing that writes the change before the debounce. Hiding `dirty` from Obsidian's scan in the emulator, which is what those versions see, a card added just before Home and killed 1s later was lost 10 times out of 10 without the handler and kept 10 out of 10 with it.

Neither of those helps when the app is killed between `pause` and `visibilitychange`: with the save on `visibilitychange` only, killed 300ms after Home, the card was lost 9 times out of 10 both with and without the handler, and on the Android 17 image, where `visibilitychange` comes over a second after `pause`, even a kill 1s after Home lost it in 5 of 11 runs. That is why the plugin saves on `pause` too. `pause` is a Capacitor event rather than a web or Obsidian API, so the `visibilitychange` handler stays for desktop and for any app version that does not dispatch it. With both (MOBILE-E2E.md, tests 29 and 30): killed 1s after Home, 10 of 10 kept on both images; killed 300ms after Home, 9 of 10 kept on the default image and 10 of 10 on the Android 17 one. The write is asynchronous, so a kill that lands right after `pause` can still lose the change.

Text still being typed, in an open card editor or the add-card box, is not a change yet and is not saved on `pause`: it becomes one only when Enter, Done or the check button commits it. That is a deliberate choice; if Android kills the app in the background before then, losing that text is accepted.
