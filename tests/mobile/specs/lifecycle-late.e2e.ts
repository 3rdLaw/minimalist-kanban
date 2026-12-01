import { backgroundKillSpec } from "./lifecycle";

// The app killed 5s after Home: well past the ~2s save debounce.
backgroundKillSpec(5000);
