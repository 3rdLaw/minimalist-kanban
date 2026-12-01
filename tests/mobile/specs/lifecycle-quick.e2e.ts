import { backgroundKillSpec } from "./lifecycle";

// The app killed 1s after Home: inside the ~2s save debounce. The plugin
// saves on Capacitor's `pause`, 640-750ms after the Home key is sent, and
// the write takes a few ms; kept in 10 of 10 runs on the default image and
// 10 of 10 on an Android 17 / WebView 145 image. With the save on
// `visibilitychange` only, which that image reports 1.8-2s after Home, it
// was lost in 5 of 11 runs there.
backgroundKillSpec(1000);
