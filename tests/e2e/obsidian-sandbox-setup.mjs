// Async half of obsidian-sandbox.ts, run as a child process so the suite can
// stay synchronous: resolve the Obsidian version, download the app and
// installer into the cache (official GitHub release assets, via
// obsidian-launcher), and build a sandboxed --user-data-dir for `vault`.
//
// Repo-agnostic: everything arrives as one JSON argument.
//   { appVersion, installerVersion, vault, cacheDir }
// Prints one JSON line on stdout:
//   { appVersion, installerVersion, installer, configDir }
// Progress goes to stderr.

import ObsidianLauncher from "obsidian-launcher";

const req = JSON.parse(process.argv[2]);
const launcher = new ObsidianLauncher({ cacheDir: req.cacheDir });

let appVersion, installerVersion;
try {
  [appVersion, installerVersion] = await launcher.resolveVersion(req.appVersion, req.installerVersion);
} catch (e) {
  // An exact installer pin that does not exist for this app version (or is
  // incompatible with it): fall back to the newest compatible installer.
  console.error(`installer ${req.installerVersion} unusable for app ${req.appVersion} (${e.message}); using latest compatible`);
  [appVersion, installerVersion] = await launcher.resolveVersion(req.appVersion, "latest");
}
const appPath = await launcher.downloadApp(appVersion);
const installer = await launcher.downloadInstaller(installerVersion);
// Writes obsidian.json (vault registered and open, updates off, CLI on),
// Chrome Preferences, a link to the app asar, and the localStorage that
// turns off restricted mode for the vault, so its community plugins load.
const configDir = await launcher.setupConfigDir({ appVersion, installerVersion, appPath, vault: req.vault });
process.stdout.write(JSON.stringify({ appVersion, installerVersion, installer, configDir }) + "\n");
