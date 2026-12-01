import { backgroundKillSpec } from "./lifecycle";

// The app killed 300ms after Home: before Android reports the app stopped
// (`visibilitychange`), but after Capacitor's `pause`, on which the plugin
// saves (docs/MOBILE.md, "Saving when the app goes to the background").
// Quarantined: with that save the card was kept in 9 of 10 runs on the
// default image and 10 of 10 on an Android 17 / WebView 145 image; the
// cause of the one loss was not established. Before it, lost in 9 of 10.
// Run with MOBILE_QUARANTINE=1.
backgroundKillSpec(300, { quarantine: "lost the card in 1 of 10 runs on the default image" });
