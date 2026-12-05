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
# One log per boot, newest LOG_KEEP kept. A single file overwritten at each
# start lost the output of an emulator that died mid-run: by the time anyone
# looked, the next boot had replaced it. $LOG stays as a link to the newest.
LOG_DIR="${EMULATOR_LOG_DIR:-$HOME/.cache/obsidian-e2e/emulator-logs}"
LOG_KEEP="${EMULATOR_LOG_KEEP:-20}"
LOG="${TMPDIR:-/tmp}/obsidian-emulator.log"
ARGS=(-avd "$AVD" -no-window -gpu swiftshader_indirect -no-audio -no-boot-anim -no-metrics -camera-back none)

[ -x "$EMULATOR" ] || { echo "no emulator at $EMULATOR (set ANDROID_HOME, or source the env.sh from setup)" >&2; exit 1; }

device_up() { "$ADB" devices | grep -q '^emulator-.*device$'; }
# Any emulator entry at all (device, offline, unauthorized): one that is dying
# can show as offline for a while.
device_listed() { "$ADB" devices | grep -q '^emulator-'; }
QEMU_PATTERN="qemu-system[^ ]* .*-avd $AVD( |\$)"
qemu_running() { pgrep -f "$QEMU_PATTERN" >/dev/null; }

# Start a new per-boot log and point $LOG at it.
new_log() {
  mkdir -p "$LOG_DIR"
  local f="$LOG_DIR/emulator-$(date +%Y%m%d-%H%M%S)-$$.log"
  : >"$f"
  ln -sfn "$f" "$LOG"
  ls -1t "$LOG_DIR"/emulator-*.log 2>/dev/null | tail -n +"$((LOG_KEEP + 1))" | xargs -r rm -f --
  BOOT_LOG="$f"
}

STOP_TIMEOUT="${EMULATOR_STOP_TIMEOUT:-30}"
LINGER_CHECK="${EMULATOR_LINGER_CHECK:-20}"

# Wait until the emulator has really gone: no emulator in `adb devices` and
# no qemu process for this AVD. `adb emu kill` only asks; without this wait a
# runner released the lock while the emulator was still dying, and the next
# lock holder found it listed, "reused" it, and failed.
wait_gone() {
  local start=$SECONDS
  while device_listed || qemu_running; do
    if (( SECONDS - start >= STOP_TIMEOUT )); then
      echo "error: the emulator has not gone ${STOP_TIMEOUT}s after the kill request" \
        "(adb lists it: $(device_listed && echo yes || echo no); qemu for $AVD running: $(qemu_running && echo yes || echo no))" >&2
      return 1
    fi
    sleep 1
  done
  echo "stopped in $((SECONDS - start))s"
}

# An emulator is listed: is it staying? A previous holder's emulator that is
# on its way out can still be listed for a few seconds; reusing it fails the
# run. It counts as running only if it is still a device after LINGER_CHECK
# seconds; if it goes, wait for it to finish going and boot a fresh one.
staying_up() {
  local start=$SECONDS
  while (( SECONDS - start < LINGER_CHECK )); do
    if ! device_up; then
      echo "an emulator was listed but is going away; waiting for it, then booting a fresh one"
      wait_gone || exit 1
      return 1
    fi
    sleep 2
  done
  return 0
}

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
    if device_listed; then
      if staying_up; then
        echo "an emulator is already running"
        exit 0
      fi
    elif qemu_running; then
      echo "a qemu process for $AVD is still exiting; waiting for it"
      wait_gone || exit 1
    fi
    [ -f "$AVD_HOME/$AVD.ini" ] || { echo "no AVD '$AVD' in $AVD_HOME" >&2; exit 1; }
    have_snapshot=0
    if [ -d "$AVD_HOME/$AVD.avd/snapshots/$SNAPSHOT" ]; then have_snapshot=1; fi
    started=$SECONDS
    new_log
    if (( have_snapshot )); then
      nohup "$EMULATOR" "${ARGS[@]}" -snapshot "$SNAPSHOT" -no-snapshot-save >"$BOOT_LOG" 2>&1 &
    else
      nohup "$EMULATOR" "${ARGS[@]}" -no-snapshot-load >"$BOOT_LOG" 2>&1 &
    fi
    wait_boot
    echo "booted in $((SECONDS - started))s (log: $BOOT_LOG)"
    wait_settled
    if (( ! have_snapshot )); then
      "$ADB" emu avd snapshot save "$SNAPSHOT"
      echo "saved snapshot '$SNAPSHOT'"
    fi
    ;;
  stop)
    if device_listed; then "$ADB" emu kill >/dev/null 2>&1 || true; fi
    # `adb emu kill` only asks, and a hung emulator does not answer (seen: it
    # stayed up through emu kill and `reboot -p`, the stop timed out, and the
    # lock was released over a live qemu). Escalate on this AVD's own qemu
    # rather than fail: TERM lets the emulator shut down, KILL is the last word.
    if ! wait_gone; then
      for sig in TERM KILL; do
        echo "sending SIG$sig to the qemu for $AVD" >&2
        pkill "-$sig" -f "$QEMU_PATTERN" || true
        STOP_TIMEOUT=15 wait_gone && exit 0
      done
      exit 1
    fi
    ;;
  last-log)
    # The tail of the newest boot's log: what a dead emulator said last.
    if [ -e "$LOG" ]; then
      echo "--- emulator log: $(readlink -f "$LOG") (last ${2:-40} lines) ---"
      tail -n "${2:-40}" "$LOG"
    else
      echo "no emulator log at $LOG"
    fi
    ;;
  *)
    echo "usage: $0 start|stop|last-log [lines]" >&2
    exit 2
    ;;
esac
