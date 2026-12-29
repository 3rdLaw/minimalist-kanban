# Android e2e

`npm run test:mobile` runs the plugin in the **real Obsidian Android app** (the
stock APK from `obsidianmd/obsidian-releases`) inside a headless Android
emulator, driven by
[wdio-obsidian-service](https://github.com/jesse-r-s-hines/wdio-obsidian-service)
through Appium + UiAutomator2. It is the mobile half of the e2e testing; the
desktop suite (TESTING.md) is separate and shares no code with it. Unlike the
desktop sandbox it needs a one-time setup (below) and an emulator, so it is
run on demand rather than on every change: run it for anything that touches
mobile layout, the soft keyboard or touch input.

**The emulator reproduces the Android soft-keyboard behaviour**, which used to
need a physical phone. With Gboard up,
`--keyboard-height` goes from `0px` to `336.38095px`, `window.innerHeight`
(915) and `visualViewport.height` (915.05) do not change, and Obsidian shrinks
`.view-content` from 814 to 478 CSS px, exactly the keyboard height. That is
the same pattern measured on a phone (there `--keyboard-height` was ~378px; the
number depends on the device's screen and keyboard).

## What the suite checks

52 tests in `tests/mobile/specs/`, against the boards in `tests/mobile/vault/`
(`Board.md`: three short lists; `Long.md`: a 25-card "Backlog" that overflows
the screen, then "Doing" and "Done"; `Code.md`: a card with a fenced code
block, a plain card, one with a link and one with a sub-task; two plain notes for link suggestions).
Gestures are real Android touch input injected through UiAutomator2 in the
`NATIVE_APP` context (taps, swipes, long-press drags, holds at the screen
edge); Enter is Gboard's own key; external changes are vault writes
(`app.vault.modify`), which reach the view the way an Obsidian Sync pull does
but are **not** Sync. Shared helpers are in `specs/helpers.ts`.

**board.e2e.ts**

1. Renders the board, with `is-mobile`, `is-phone` and `is-android` on `body`.
2. Keyboard layout: taps the add-card box under the 25-card list (it starts
   below where the keyboard will be) and checks Obsidian's documented
   behaviour (innerHeight unchanged, `.view-content` shrank by the keyboard
   height) and the plugin's (the board fills the shrunk view, ends above the
   keyboard, nothing scrolled, the focused box above the keyboard).
3. Long-press drag of a card to another list: the file has it in the new list
   and not the old one, and an external write afterwards updates the board in
   place (no drag state left behind).

**touch.e2e.ts**

4. A swipe that starts on a card scrolls its list, moves nothing and leaves
   SortableJS idle (logs the `pointercancel` count).
5. Long-press drag of a card out of a list long enough to scroll, with no
   `pointercancel`. The press is on the card's title: the ⋮ button is
   filtered by SortableJS, so a press there scrolls the list instead (the
   cause of an earlier false report of this as a bug).
6. A sideways swipe on a card scrolls the board and opens no sidebar.
7. A half-typed card and the keyboard survive an external write that follows
   a scroll swipe.
8-9. Lists reorder by a touch drag on the handle, with no press and with a
   150ms press.
10. Holding a card at the right edge auto-scrolls the board, and it drops in
    the off-screen "Done" list.

**keyboard.e2e.ts**

11. Tapping a card low in a long list scrolls its editor above the keyboard,
    caret at the end (it records when Obsidian finished shrinking the view).
12. The same, with the board held at full height until 1300ms after the focus,
    so the view shrinks late whatever the emulator's own timing (it checks
    that the late resize really happened).
13. An external write that leaves the lists alone keeps the keyboard up and
    the half-typed card.
14. Text a remount destroyed comes back in the draft notice: Copy puts it on
    the Android clipboard (read with `getClipboard`), a tap on the text does
    not dismiss it, Dismiss does.
15. A `[[` suggestion is accepted with a tap.
16. `[[` suggestions for the add-card box under a long list open above the
    keyboard, and one is accepted with a tap there.
17. The card menu opens with a tap on ⋮; "Edit card" opens the keyboard.
18. "Move to list" (flat on phones), Delete, and a tap on Undo.
19. The add-card box under a full list is clear of Obsidian's floating
    navigation bar. From Obsidian 1.16 the bar and the menus are native views,
    outside the page: `navigationBar()` and `menuItem()` in `helpers.ts` find
    them through UiAutomator.

**enter.e2e.ts** ("Enter key adds new line on mobile")

20-21. Setting off: Gboard's action key submits a card ("send" hint) and
    commits an inline edit ("done" hint).
22. Setting on: Enter adds a line break in the add-card box and in the card
    editor, and adds no card.
23. Setting on: a tap on the check button adds the card, clears the box and
    keeps focus and the keyboard.
24. Setting on: the check button does not submit whitespace.
25. Setting on: the check button commits a multi-line edit, and the file keeps
    the line break.
26. Setting on: the check button is above the keyboard and inside its list,
    and a tap on the card's ⋮ next to it still opens the menu.
27. Setting off: Enter on Gboard while the typed word is still being
    composed (types on Gboard's own letter keys; see "Gboard's keys" below).

**lifecycle-late.e2e.ts, lifecycle-quick.e2e.ts, lifecycle-instant.e2e.ts**
(each force-stops the app, so each runs in its own session; the timing of
what happens on Home is in docs/MOBILE.md, "Saving when the app goes to the
background")

28. A card added just before Home survives the app being killed 5s later.
29. The same, killed 1s after Home (inside the ~2s save debounce; the
    plugin saves on Capacitor's `pause`, which comes as Home is pressed, and
    again, finding nothing left, on `visibilitychange`). Kept in 10 of 10
    runs on the default image and 10 of 10 on an Android 17 / WebView 145
    image. With the save on `visibilitychange` only it was kept 10 of 10 on
    the default image but lost in 5 of 11 on the Android 17 one, where
    `visibilitychange` comes 1.8-2s after Home.
30. **Quarantined**: the same, killed 300ms after Home. With the save on
    `pause`, kept in 9 of 10 runs on the default image (the lost one was
    killed 1381ms after the Home key was sent; why it was lost was not
    established) and 10 of 10 on the Android 17 image. Before that save it
    was lost in 9 of 10 runs, the kill landing before `visibilitychange`.

**layout.e2e.ts** (its own session, as it turns the screen)

31. Landscape: the add-card box under the 25-card list, tapped, ends up
    above the keyboard and below the floating view header.
32. Setting on: the add-card box with 15 lines stops at 40% of the board's
    height and scrolls, the list keeps at least 30% of the lane, and the
    check button stays above the keyboard.
33. Setting on: the editor of the last card in the 25-card list, grown by
    eight lines, ends inside the list, check button included.
34. Obsidian's font size at 24: the board's text is 19.5px, nothing sticks
    out of a list, the lists end inside the board, and the checkbox sits on
    the card's first line. Saves a screenshot (`font-size-24-portrait.png`).

**cards.e2e.ts** (from the second exploratory pass)

35. A card being edited when the board is toggled to Markdown (the view
    header's button) is saved before the Markdown view opens, which shows
    it, and no draft notice reports it as unsaved.
36. A code block card shows no copy button, the code and the card end
    inside the card's own box, a hit test where the button was lands on the
    code, and a tap there opens the card's editor.
37. The undo toast after Delete card sits below the floating view header
    (each header button still takes its own taps), inside the view and
    above the floating navigation bar; a tap on Undo restores the card.
38. A tap on a card's blank part, below its one line of text, opens its
    editor.
39. A long-press drag that comes back to where it started opens no editor
    and moves nothing; nor does a press held still for 900ms (that one
    relies on Android sending no click after a long press); nor does a
    drag of 4px that stays inside the tap slop, which Chrome for Android
    ends with a click on the card.
40. A tap on a link in a card follows it and opens no editor.
41. A tap on a task checkbox in a card's text opens the card's editor on
    its text, and neither ticks the box on screen nor changes the file.

**add-card.e2e.ts**

42. "Add card" from a note: the text box, the list and Add are above the
    keyboard; a list is picked and the card added by tap, and saved.
43. In that dialog, Back closes the link suggestions first and then the
    dialog; the text is there on reopening; Enter adds the card.
44. "New kanban board": name, folder and Create are above the keyboard.
45. "Add card" in the menu of Obsidian's icon opens the dialog. The test
    long-presses the icon in the app drawer: the one on the home screen, if
    any, is a launcher suggestion, and a press there may show no menu.
    With Obsidian running; from a cold start it was only tried by hand.
46. "Other text" under a list: an entry's remove button is at least 32px
    and works by tap, as does Undo.

And in **keyboard.e2e.ts**:

47. The button that switches views is left of the bookmark on the board and
    in Markdown. From 1.16 this reads the native header, which draws the
    page's buttons in their order but never draws a bookmark filled.

And in **taps.e2e.ts**:

48. The tap areas of a card's checkbox and of the ⋮ buttons, measured by
    hit-testing outwards from their centres: 44px, but 36-37px wide in a card,
    where they stop short of the text, and the card no taller. Android also
    gives a tap up to about 10px outside a control to that control, which
    hit-testing does not show.
49. Real taps at the edges of the checkbox's area tick that card only, and a
    tap on either end of the text opens the editor.
50. A long-press drag that starts in the checkbox's area moves the card and
    does not tick it.
51. Archive and Delete come before the lists in a card's menu, and a tap on
    the "Move to list" heading does nothing.

And in **cards.e2e.ts**:

52. A cleared card (Enter) and a cleared list name (a tap elsewhere) keep
    their text and one Notice says why; closing the board with a cleared
    editor open says nothing. The file does not change.

### Expected failures, quarantine and mutations

- **Expected failures** (`knownBug()` in `helpers.ts`; no test uses it at
  the moment): the test states the correct behaviour, runs, and passes while
  the bug reproduces, logging the measurements to the console and to
  `tests/mobile/artifacts/known-bugs.log`.
  If the correct behaviour starts to hold, the test **fails** and says to
  remove the wrapper. Any other error (a timeout in setup) still fails.
- **Quarantine**: quarantined tests are listed as pending and only run with
  `MOBILE_QUARANTINE=1 npm run test:mobile`. One is: 30 (killed 300ms after
  Home), which the save on `pause` brought from 1 of 10 kept to 9 of 10 on
  the default image, not yet enough to gate on. Test 27 (Enter while Gboard
  is still composing) was quarantined while it tapped the keys by screen
  position, and was released once it found them through UiAutomator. Test 29, killed 1s
  after Home, was quarantined after losing the card in 1 of 4 runs and was
  released once the plugin saved on `visibilitychange`.
- **Mutations**: `MOBILE_MUTATION=<name>` injects known-bad CSS from the test
  side to prove a layout test can fail; it must make the named test fail.
  `no-absolute` (drops the board's absolute positioning) fails test 2;
  `no-phone-padding` fails test 19; `overflow-hidden` (the pre-0.5.0 rule,
  with the `focusin` reset blocked) no longer fails anything on Obsidian
  1.15.1 / WebView 133 (docs/MOBILE.md).

`npm run test:mobile -- --spec ./specs/touch.e2e.ts` runs one spec file, and
`-- --mochaOpts.grep "<title part>"` one test.

The spec files share one session, because each session reinstalls Obsidian
and sets it up (about 9 s). `layout` and the `lifecycle` files keep their own
(`ALONE` in `wdio.mobile.conf.mts`). A new file joins the shared session, so
its hooks must put back any setting they change. If the session dies, every
later file in it fails with "invalid session id": only the first failure
counts. The laptop going to sleep mid-run does that.

A failed test saves a full-screen screenshot to
`tests/mobile/artifacts/failed-<test>.png`; several tests save named
screenshots there too. Run logs (including Appium's) go to
`tests/mobile/artifacts/logs/`.

## Setup from scratch (Linux x86_64)

Needs KVM, ~14 GB free disk (SDK 5.5 GB; AVD 2.2 GB fresh, 7.4 GB after runs
with the snapshot below) and ~3 GB free RAM for a 2 GB AVD. No root is needed if your
user can open `/dev/kvm`: check with `test -r /dev/kvm -a -w /dev/kvm`. On a
desktop session logind usually grants that through an ACL; otherwise someone
with root must add you to the `kvm` group (`sudo usermod -aG kvm $USER`, then
log in again).

Steps 1-3 are what the maintainer's bootstrap script automates (a `setup.sh`
kept outside this repo, with every version pinned and checksummed); done by
hand they are:

1. **A JDK (17+)**, needed by `avdmanager` and `apksigner`. An Eclipse Temurin
   21 tarball unpacked anywhere is enough. Avoid `brew install openjdk@21`: it
   also upgrades every installed formula it depends on (31 of them, glib and
   dbus included, when this was written).

2. **The Android SDK command-line tools**, unzipped so that
   `$ANDROID_HOME/cmdline-tools/latest/bin/` exists. The current zip name is in
   `https://dl.google.com/android/repository/repository2-3.xml`
   (`commandlinetools-linux-<build>_latest.zip`, with its SHA-1).

   Since cmdline-tools 23, `sdkmanager` is a deprecated wrapper around the
   "Android CLI" (`cmdline-tools/latest/bin/android`). Its first `sdk install`
   **accepts the SDK licence without asking** and writes
   `$ANDROID_HOME/licenses/`; `sdkmanager --licenses` is a no-op. Read the
   terms at https://developer.android.com/studio/terms before installing. The
   CLI unpacks itself (about 340 MB) into `~/.android/{bin,cli}` and updates
   itself; `--no-metrics` turns its usage metrics off.

   ```bash
   export JAVA_HOME=...            # the JDK from step 1
   export ANDROID_HOME=$HOME/Android/Sdk
   export PATH=$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
   android --no-metrics --sdk=$ANDROID_HOME sdk install platform-tools emulator \
     build-tools/36.0.0 system-images/android-36/google_apis/x86_64
   ```

   `android sdk install <package>@<version>` takes a version, but Google's
   repository only serves the current revision of platform-tools, the emulator
   and the system image, so an older one cannot be installed once a newer one
   is out.

3. **The AVD.** The name `obsidian_test` is what the config expects
   (`OBSIDIAN_AVD` overrides it).

   ```bash
   echo no | avdmanager create avd -n obsidian_test \
     -k "system-images;android-36;google_apis;x86_64" -d pixel_6
   ```

   Then check `~/.android/avd/obsidian_test.avd/config.ini`:
   `hw.keyboard=no` (the default for `pixel_6`; with `yes` Android assumes a
   hardware keyboard and **never shows the soft keyboard**), `hw.ramSize=2G`.
   The emulator rewrites this file as `key = value` on its first boot and
   sets the data partition to 6 GB whatever the file said (seen with 4G and 10G).

4. **Node packages.** They live in `tests/mobile/package.json`, not the root
   one, so the plugin's own `npm audit` (part of the release flow) is not
   affected; see "Dependencies" below.

   ```bash
   npm ci && npm --prefix tests/mobile ci
   ```

   `npm --prefix tests/mobile run check` typechecks the specs. It is not part
   of `npm run lint`, because it needs `tests/mobile/node_modules`, which only
   people who run this suite install.

Nothing else is downloaded by hand: on the first run wdio-obsidian-service
fetches the Obsidian APK from `obsidianmd/obsidian-releases` and Appium fetches
a chromedriver matching the emulator's WebView (that is what the
`chromedriver_autodownload` Appium flag in the config allows). Both are cached
in `tests/mobile/.obsidian-cache/` (gitignored).

## Running

```bash
npm run build          # the specs load this checkout's main.js/styles.css
npm run test:mobile    # preflight, then boot the emulator if needed, run, stop it
node tests/mobile/run.mjs --preflight   # only report what is missing
```

`tests/mobile/run.mjs` (shared byte-for-byte with the sibling repo) first
checks the setup: the SDK, the AVD, `/dev/kvm` and this harness's packages,
sourcing `~/Android/env.sh` if `ANDROID_HOME` is unset. Anything missing is
listed with its fix, and the run exits 1, or 77 ("skipped") under
`MOBILE_E2E_OPTIONAL=1`, which is how `npm run verify` reports the Android
stage as skipped rather than failed. It then takes the shared emulator lock
(`~/.cache/obsidian-e2e/emulator.lock`, with `flock -o` so a booted emulator
does not inherit it), boots the emulator if none is running, runs the specs,
and stops the emulator only if this run booted it. Environment switches such
as `MOBILE_QUARANTINE` and `MOBILE_MUTATION` pass through to the specs.

`tests/mobile/emulator.sh start` boots the AVD headless
(`-no-window -gpu swiftshader_indirect -no-audio -no-boot-anim`) and waits for
the guest's 1-minute load average to drop below 4 before returning. The first
time, it then saves a snapshot named `settled`; later starts resume from it.

Each boot writes its own log under `~/.cache/obsidian-e2e/emulator-logs/` (the
newest 20 are kept; `/tmp/obsidian-emulator.log` links to the latest), so an
emulator that dies leaves its last output behind. When a run fails and no
emulator is listed afterwards, `run.mjs` prints "THE EMULATOR DIED DURING THIS
RUN" and the tail of that log (`emulator.sh last-log [lines]`): the step errors
above it ("invalid session id", "device not found") are consequences, not test
results. `emulator.sh stop` waits for the emulator to go; one that ignores
`adb emu kill` gets SIGTERM and then SIGKILL on that AVD's qemu, so the lock
is never released over a live emulator.

Measured on a 16 GB laptop (8 GB of it in use by other things):

| step | time |
|---|---|
| first boot of a new AVD | 67 s to `boot_completed` |
| later cold boots | 33-56 s to `boot_completed`, then ~140 s until idle |
| boot from the `settled` snapshot | 13 s, ~33 s until idle |
| `npm run test:mobile`, booting from the snapshot | about 9 min for the 51 tests that run (541 s; 807 s on battery) |

## What it can and cannot verify

Can:

- Anything in the real app's WebView: DOM, computed styles, Obsidian's API
  (`browser.executeObsidian`), the vault files (`obsidianPage.read`).
- The real soft keyboard and Obsidian's resize in response to it, as above.
- Real touch input: Appium W3C pointer actions in the `NATIVE_APP` context
  become Android `MotionEvent`s, so the page sees genuine `touchstart`/
  `pointerdown`, the WebView fires `contextmenu` on a long press, and
  SortableJS's touch delay applies.
- Full-screen screenshots, keyboard and system UI included (switch to
  `NATIVE_APP` and `saveScreenshot`; a WebView-context screenshot shows the
  page only).

Cannot, or not without more work:

- A physical device's exact numbers. The emulated Pixel 6 is 412 x 915 CSS px
  at DPR 2.625 and its Gboard is 336 px tall; a real phone differs.
- Performance. The GPU is software-rendered (SwiftShader) and the guest is
  slow; never assert on timings.
- iOS. wdio-obsidian-service has no iOS support.
- Obsidian Sync, or anything needing an account.
- The API 36 system image ships WebView 133 (Chrome/133.0.6943.137), which
  is older than what an updated phone runs. A `google_apis` image cannot
  update it from the Play Store; a `google_apis_playstore` image could, at the
  cost of a Google sign-in.

## Known quirks

- **Do not run tests right after a cold boot.** For about two minutes after
  `sys.boot_completed` the guest load average sits at 10-17. Tests run in that
  window failed every time (2 of 2): SystemUI raised "System UI isn't
  responding", the keyboard height never settled and the `NATIVE_APP` lookup
  of the WebView failed. Separately, on the AVD's very first boot, `adb shell`
  stopped answering altogether about 8 minutes after boot, mid-run, and the
  run hung until killed (a first boot does more background work, so it may
  need longer to settle). Letting Appium boot the AVD
  (`appium:avd` with nothing running) lands in exactly that window, which is
  why `test:mobile` runs `emulator.sh start` first.
- **Gboard's keys.** `gboard()` in `helpers.ts` taps Gboard's own keys
  (the action key, Space, letters). Gboard exposes each key as an
  accessibility node (content-desc `q`, `Space`, `Send`, ...; the action key
  has resource-id `key_pos_ime_action` whatever its label), but in the
  keyboard's own window, which UiAutomator2 leaves out of the page source
  unless its `enableMultiWindows` setting is on; `gboardKeys()` turns it on
  for one page-source read. A key not found there is tapped by its position
  on the API 36 image's QWERTY layout instead, and the run log says so
  ("tapping it by position"). The letter keys' resource-ids differ between
  Gboard versions (`key_pos_0_0` on 15.x, `D01` on 17.x), so letters are
  matched by content-desc.
- **Scope selectors to the board under test.** `openFile()` leaves earlier
  boards open in hidden tabs, and a hidden leaf can still match
  `.workspace-leaf.mod-active`. `openBoard()` in `helpers.ts` closes every
  board first, opens the file and marks its view `.kb-test-leaf`; every
  selector is scoped to that.
- **mocha must be 10.x.** `@wdio/mocha-framework` 9 bundles mocha 10; with a
  different top-level mocha, `import { describe } from "mocha"` resolves to a
  second copy and fails with "Cannot read properties of undefined (reading
  'describe')".
- **The emulator may be shared.** It is one AVD per machine, and the sibling
  plugin's suite may be using it. Check `adb devices` before starting a run,
  and never `emulator.sh stop` an emulator you did not start.
- **`touchend` never reached `window`** in the drag test (3 of 3 runs), while
  `pointerup` did and the drop completed. The likely cause is that the drop
  re-renders the lane and the touch target is detached before `touchend` is
  dispatched, but that is not confirmed. No `pointercancel`/`touchcancel` and
  no `dragstart` were seen, so on this setup SortableJS did not use native
  HTML5 drag and drop.
- **A second lane is only partly on screen** on a phone; the drag aims at its
  visible part so the gesture stays on the display.
- `chromedriver` is fetched at run time (Chrome for Testing) to match the
  emulator's WebView; the first run on a new WebView version needs network.

## Dependencies

The harness pins the WebdriverIO 9 / Appium 3 line that wdio-obsidian-service's
sample plugin uses (`@wdio/*` 9.32, `appium` 3.9.1,
`appium-uiautomator2-driver` 7.6.2, `wdio-obsidian-service` 3.5.0).
`npm audit` in `tests/mobile` reports 41 advisories (2 critical, 23 high), all
in that tool chain (Appium's server stack, proxy agents, `shell-quote`,
`xmldom`, ...); `npm audit fix` without `--force` clears only a few. The
`--force` fixes are major upgrades (WebdriverIO 10, Appium 4,
uiautomator2-driver 10), and WebdriverIO 10 did not install cleanly next to
`expect-webdriverio` 6 when tried. These are dev-only tools that run locally
against an emulator, which is why they are kept out of the root
`package.json`: the root `npm audit` is unchanged.

## Firefox for Android (feasibility note, not part of the suite)

Driving Firefox for Android in the same emulator works with plain geckodriver,
no Appium needed:

- Install the official APK, e.g.
  `https://archive.mozilla.org/pub/fenix/releases/<version>/android/fenix-<version>-android-x86_64/fenix-<version>.multi.android-x86_64.apk`,
  with `adb install`. Check `apksigner verify --print-certs` shows Mozilla's
  "Release Engineering" certificate.
- Run geckodriver (from `mozilla/geckodriver` releases) on the host with `adb`
  on `PATH` and create a session with:

  ```json
  {"capabilities": {"alwaysMatch": {
    "browserName": "firefox",
    "moz:firefoxOptions": {
      "androidPackage": "org.mozilla.firefox",
      "androidDeviceSerial": "emulator-5554",
      "androidIntentArguments": ["-a", "android.intent.action.VIEW",
        "-d", "about:blank", "--ez", "automationtest", "true"]
    }}}}
  ```

  The intent arguments are geckodriver 0.37.1's documented workaround for
  Firefox 153+ hanging in its onboarding flow under automation. They were used
  here, and running without them was not tried.
- The emulator reaches the host's loopback at `10.0.2.2`, so a server bound to
  `127.0.0.1` on the host is enough (`http://10.0.2.2:<port>/`).
- Navigation, `execute/sync` and `screenshot` all work (the screenshot is the
  page viewport only). Any WebDriver client works, including WebdriverIO with
  `hostname: "localhost", port: 4444`.

Tested with Firefox 161.0 (x86_64), geckodriver 0.37.1, on the same API 36
emulator: session creation took about 15 s.
