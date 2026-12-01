import { backgroundKillSpec } from "./lifecycle";

// The app killed 1s after Home: inside the ~2s save debounce.
// Quarantined: the card was lost in 1 of 4 runs (Home 695ms after the card
// appeared, killed at 1921ms) and kept in the other 3 (killed at 1744-2183ms).
// Whether that is an intermittent loss in Obsidian's pause handling or an
// artefact of the emulator is not settled. Run with MOBILE_QUARANTINE=1.
backgroundKillSpec(1000, { quarantine: "lost the card in 1 of 4 runs" });
