#!/usr/bin/env bash
# Start or stop the headless Android emulator used by `npm run test:mobile`.
# Repo-agnostic: the same file serves every plugin repo that has the Android
# e2e harness; keep the copies identical. See docs/MOBILE-E2E.md.
#
#   emulator.sh start   # boot (from the "settled" snapshot if any) and wait until idle
#   emulator.sh stop
#
# Why not let Appium boot the AVD: a freshly booted emulator spends the next
# ~2 minutes at a guest load average of 10-17 (dexopt, Play services, ...).
# Tests run in that window fail: SystemUI raises "System UI isn't responding",
# the soft keyboard never settles and adb itself can stop answering. So this
# waits for the load to drop, and saves a snapshot of that settled state so
# later boots resume from it instead.
#
# Honours ANDROID_HOME, ANDROID_USER_HOME, ANDROID_EMULATOR_HOME and
# ANDROID_AVD_HOME (resolved the way the emulator resolves them), and
# OBSIDIAN_AVD for the AVD name.
set -euo pipefail

AVD="${OBSIDIAN_AVD:-obsidian_test}"
SNAPSHOT="settled"
LOAD_MAX="${EMULATOR_LOAD_MAX:-4}"
SETTLE_TIMEOUT="${EMULATOR_SETTLE_TIMEOUT:-300}"
ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
USER_HOME="${ANDROID_EMULATOR_HOME:-${ANDROID_USER_HOME:-$HOME/.android}}"
AVD_HOME="${ANDROID_AVD_HOME:-$USER_HOME/avd}"
ADB="$ANDROID_HOME/platform-tools/adb"
EMULATOR="$ANDROID_HOME/emulator/emulator"
LOG="${TMPDIR:-/tmp}/obsidian-emulator.log"
ARGS=(-avd "$AVD" -no-window -gpu swiftshader_indirect -no-audio -no-boot-anim -no-metrics -camera-back none)

[ -x "$EMULATOR" ] || { echo "no emulator at $EMULATOR (set ANDROID_HOME, or source the env.sh from setup)" >&2; exit 1; }

device_up() { "$ADB" devices | grep -q '^emulator-.*device$'; }

wait_boot() {
  "$ADB" wait-for-device
  until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 1; done
}

wait_settled() {
  local start=$SECONDS load
  # Let the post-boot burst start before sampling, or the first low reading passes.
  sleep 20
  while :; do
    load=$("$ADB" shell cat /proc/loadavg | cut -d' ' -f1)
    if awk -v l="$load" -v m="$LOAD_MAX" 'BEGIN { exit !(l < m) }'; then
      echo "settled: load $load after $((SECONDS - start))s"
      return 0
    fi
    if (( SECONDS - start > SETTLE_TIMEOUT )); then
      echo "warning: load still $load after ${SETTLE_TIMEOUT}s; continuing" >&2
      return 0
    fi
    sleep 5
  done
}

case "${1:-}" in
  start)
    if device_up; then
      echo "an emulator is already running"
      exit 0
    fi
    [ -f "$AVD_HOME/$AVD.ini" ] || { echo "no AVD '$AVD' in $AVD_HOME" >&2; exit 1; }
    have_snapshot=0
    if [ -d "$AVD_HOME/$AVD.avd/snapshots/$SNAPSHOT" ]; then have_snapshot=1; fi
    started=$SECONDS
    if (( have_snapshot )); then
      nohup "$EMULATOR" "${ARGS[@]}" -snapshot "$SNAPSHOT" -no-snapshot-save >"$LOG" 2>&1 &
    else
      nohup "$EMULATOR" "${ARGS[@]}" -no-snapshot-load >"$LOG" 2>&1 &
    fi
    wait_boot
    echo "booted in $((SECONDS - started))s (log: $LOG)"
    wait_settled
    if (( ! have_snapshot )); then
      "$ADB" emu avd snapshot save "$SNAPSHOT"
      echo "saved snapshot '$SNAPSHOT'"
    fi
    ;;
  stop)
    if device_up; then "$ADB" emu kill; fi
    ;;
  *)
    echo "usage: $0 start|stop" >&2
    exit 2
    ;;
esac
