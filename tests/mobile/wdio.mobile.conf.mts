import * as fs from "fs";
import * as path from "path";
import { env } from "process";

// Runs the specs in tests/mobile/specs against the REAL Obsidian Android app
// in an Android emulator, through Appium + UiAutomator2. Setup and caveats:
// docs/MOBILE-E2E.md.

const root = path.resolve(import.meta.dirname, "../..");

// Each session reinstalls Obsidian and sets it up (about 9s), so the spec
// files share one, except those that turn the screen or force-stop the app.
// Every test resets the vault itself. A new file joins the shared session.
const ALONE = /^(layout|lifecycle-.*)\.e2e\.ts$/;
const specDir = path.join(import.meta.dirname, "specs");
const specFiles = fs.readdirSync(specDir).filter((f) => f.endsWith(".e2e.ts")).sort();
const inDir = (f: string) => path.join(specDir, f);

export const config: WebdriverIO.Config = {
  runner: "local",
  framework: "mocha",
  specs: [
    specFiles.filter((f) => !ALONE.test(f)).map(inDir),
    ...specFiles.filter((f) => ALONE.test(f)).map(inDir),
  ],

  maxInstances: 1, // one emulator, one Appium session
  hostname: env.APPIUM_HOST || "localhost",
  port: parseInt(env.APPIUM_PORT || "4723"),

  capabilities: [
    {
      browserName: "obsidian",
      browserVersion: env.OBSIDIAN_MOBILE_VERSION || "latest",
      platformName: "Android",
      "appium:automationName": "UiAutomator2",
      // A running emulator for this AVD is reused. If none is running Appium
      // boots one with avdArgs, but tests started straight after a cold boot
      // fail (see emulator.sh), so `npm run test:mobile` boots it first.
      // The AVD must have hw.keyboard=no or the soft keyboard never opens.
      "appium:avd": env.OBSIDIAN_AVD || "obsidian_test",
      "appium:avdLaunchTimeout": 180_000,
      "appium:avdReadyTimeout": 180_000,
      "appium:avdArgs":
        "-no-window -gpu swiftshader_indirect -no-audio -no-boot-anim -no-metrics -no-snapshot -camera-back none",
      // The service resets Obsidian itself when it needs to.
      "appium:noReset": true,
      "appium:adbExecTimeout": 60_000,
      "wdio:obsidianOptions": {
        plugins: [root],
        vault: path.join(import.meta.dirname, "vault"),
      },
    },
  ],

  services: [
    "obsidian",
    [
      "appium",
      {
        args: { allowInsecure: "*:chromedriver_autodownload,*:adb_shell" },
      },
    ],
  ],
  reporters: ["obsidian"],

  mochaOpts: {
    ui: "bdd",
    timeout: 120_000,
  },
  waitforInterval: 250,
  waitforTimeout: 10_000,
  logLevel: "warn",
  outputDir: path.join(import.meta.dirname, "artifacts/logs"),

  cacheDir: path.join(import.meta.dirname, ".obsidian-cache"),
  injectGlobals: false,
};
