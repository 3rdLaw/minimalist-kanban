import { backgroundKillSpec } from "./lifecycle";

// The app killed 1s after Home: inside the ~2s save debounce.
backgroundKillSpec(1000);
