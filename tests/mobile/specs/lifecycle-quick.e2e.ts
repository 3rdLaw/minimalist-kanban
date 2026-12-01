import { backgroundKillSpec } from "./lifecycle";

// The app killed 1s after Home: inside the ~2s save debounce, but after
// Android reports the app stopped (`visibilitychange`), where the plugin and
// Obsidian 1.15+ both save. That report came 450-1050ms after Home, so the
// margin is narrow: in 20 runs the write finished 34-984ms before the kill.
backgroundKillSpec(1000);
