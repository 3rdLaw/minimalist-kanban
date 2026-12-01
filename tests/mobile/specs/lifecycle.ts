import { browser } from "@wdio/globals";
import { before, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  QUARANTINE,
  KEYCODE,
  WEBVIEW,
  inLane,
  keyboardUp,
  knownBug,
  openBoard,
  pressKey,
  screenshot,
  section,
  tap,
  waitForCard,
} from "./helpers";

// Android may kill a backgrounded app at any time. The view saves through
// Obsidian's requestSave(), which is debounced (~2s), so a change made just
// before the user switches away is the one at risk. These specs force-stop
// the app, so each runs alone, in its own session (one spec file each).

const APP = "md.obsidian";

async function shell(command: string, args: string[]): Promise<string> {
  return (await browser.execute("mobile: shell", { command, args })) as string;
}

/**
 * Adds a card, presses Home, waits `backgroundMs`, force-stops the app and
 * reads the board file straight from the device's storage.
 * `bug` marks a variant that currently loses the card (see knownBug).
 */
export function backgroundKillSpec(backgroundMs: number, opts: { bug?: string; quarantine?: string } = {}): void {
  const { bug, quarantine } = opts;
  describe(`App lifecycle on Android (killed ${backgroundMs}ms after Home)`, function () {
    before(async function () {
      const platform = await obsidianPage.getPlatform();
      assert.ok(platform.isAndroidApp, "not running in the Android app");
      await obsidianPage.resetVault();
    });

    const test = quarantine && !QUARANTINE ? it.skip : it;
    test(`${quarantine ? "[quarantined] " : ""}keeps a card added just before the app is sent to the background and killed ${backgroundMs}ms later`, async function () {
      await openBoard(BOARD, 3);
      const file = `${obsidianPage.getVaultPath()}/${BOARD}`;
      // Control: the file is readable at that path and holds the board.
      assert.ok((await shell("cat", [file])).includes("Buy milk"), `cannot read ${file} on the device`);

      await tap(await inLane(0, ".kb-add-item-input"));
      await keyboardUp();
      await browser.keys("saved before kill");
      // Android's own Enter key event (not chromedriver's): submits the card.
      await pressKey(KEYCODE.ENTER);
      await waitForCard("saved before kill");
      const t0 = Date.now();
      await pressKey(KEYCODE.HOME);
      const toHome = Date.now() - t0;
      await new Promise((r) => setTimeout(r, backgroundMs)); // the time in the background is the variable under test
      await shell("am", ["force-stop", APP]);
      const killedAfter = Date.now() - t0;
      const text = await shell("cat", [file]);
      console.log(`card shown -> Home ${toHome}ms -> force-stop ${killedAfter}ms; To Do on disk: ${JSON.stringify(section(text, "To Do"))}`);

      // Bring the app back for the service's own teardown.
      await browser.execute("mobile: activateApp", { appId: APP });
      await browser
        .waitUntil(async () => (await browser.getContexts()).some((c) => JSON.stringify(c).includes(WEBVIEW)), {
          timeout: 60_000,
        })
        .catch(() => {});
      await browser.switchContext(WEBVIEW).catch(() => {});
      await screenshot(`after-relaunch-${backgroundMs}`).catch(() => {});

      const check = async () =>
        assert.ok(
          section(text, "To Do").includes("saved before kill"),
          `card lost: Home pressed ${toHome}ms after the card appeared, app killed ${killedAfter}ms after; ` +
            `To Do on disk: ${JSON.stringify(section(text, "To Do"))}`,
        );
      if (bug) await knownBug(bug, check);
      else await check();
    });
  });
}
