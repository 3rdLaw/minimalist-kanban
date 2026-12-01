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

`tests/mobile/specs/board.e2e.ts`, against `tests/mobile/vault/Board.md`:

1. **Renders the board**: three `.kb-lane`s, and `body` has `is-mobile`,
   `is-phone`, `is-android`.
2. **Keyboard layout**: taps the first add-card box, waits for
   `--keyboard-height` to settle, and asserts that Android reports the soft
   keyboard shown, that Obsidian's documented behaviour holds (innerHeight
   unchanged, `.view-content` shrank by the keyboard height), and the
   plugin's: the board fills the shrunk view, ends above the keyboard, is not
   scrolled up, the focused box is inside it and no lane extends past its
   bottom. It saves `tests/mobile/artifacts/keyboard-up.png` (full device
   screen, keyboard included).
3. **Real touch drag**: a long-press drag of "Buy milk" into "In Progress",
   injected as an Android touch gesture through UiAutomator2 (not synthetic
   DOM events), then checks the Markdown file and that SortableJS left no
   `sortable-chosen`/`-ghost`/`-drag` class behind. It logs which DOM events
   the page received.

A failed test saves a full-screen screenshot to
`tests/mobile/artifacts/failed-<test>.png`. Run logs (including Appium's) go
to `tests/mobile/artifacts/logs/`.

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
npm run test:mobile    # boots the emulator if needed, then runs the specs
tests/mobile/emulator.sh stop
```

`tests/mobile/emulator.sh start` boots the AVD headless
(`-no-window -gpu swiftshader_indirect -no-audio -no-boot-anim`) and waits for
the guest's 1-minute load average to drop below 4 before returning. The first
time, it then saves a snapshot named `settled`; later starts resume from it.

Measured on a 16 GB laptop (8 GB of it in use by other things):

| step | time |
|---|---|
| first boot of a new AVD | 67 s to `boot_completed` |
| later cold boots | 33-56 s to `boot_completed`, then ~140 s until idle |
| boot from the `settled` snapshot | 13 s, ~33 s until idle |
| `npm run test:mobile`, emulator already up | 27-50 s (tests themselves 14-22 s) |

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
- **Scope selectors to the active leaf.** `openFile()` in each test can leave
  earlier boards open in background tabs; their elements exist but are not
  interactable. The specs prefix everything with
  `.workspace-leaf.mod-active`.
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
