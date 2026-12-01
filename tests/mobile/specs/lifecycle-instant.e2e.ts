import { backgroundKillSpec } from "./lifecycle";

// The app killed 300ms after Home: before Android reports the app stopped,
// so before anything saves (docs/MOBILE.md, "Saving when the app goes to the
// background"). Quarantined: the card was lost in 9 of 10 runs with the
// plugin's save on `visibilitychange` and in 9 of 10 without it; each kept
// card was a run where the Home key press itself took over 1.1s.
// Run with MOBILE_QUARANTINE=1.
backgroundKillSpec(300, { quarantine: "lost the card in 9 of 10 runs: killed before the app is reported stopped" });
