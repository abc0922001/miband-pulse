#!/usr/bin/env bash
set -euo pipefail

APK_FILE="${1:-$(ls release-apk/*.apk 2>/dev/null | head -n 1 || true)}"
if [ -z "${APK_FILE}" ] || [ ! -f "${APK_FILE}" ]; then
  echo "::error::Android APK not found (checked argument and release-apk/*.apk)."
  exit 1
fi

echo "Installing APK: ${APK_FILE}"
adb logcat -c
adb install -r "${APK_FILE}"

# Acquire adb root on AOSP userdebug emulators BEFORE disabling networking so airplane mode /
# Wi-Fi / mobile data toggles have the privileges they need and do not silently fail before launch.
HAS_ADB_ROOT=0
if adb root >/dev/null 2>&1; then
  adb wait-for-device
  HAS_ADB_ROOT=1
else
  echo "::warning::adb root unavailable on this emulator; offline toggles and on-device SQLite inspection may be restricted."
fi

# Put the CI emulator offline before launching the release APK so automated smoke tests
# verify startup + SQLite init without sending synthetic traffic to production Umami Cloud.
adb shell cmd connectivity airplane-mode enable >/dev/null 2>&1 || true
adb shell svc wifi disable >/dev/null 2>&1 || true
adb shell svc data disable >/dev/null 2>&1 || true

adb shell am start -W -n dev.cmwang.mibandpulse/.MainActivity

# Wait up to 30s for WebView, CapacitorSQLite, and React app bootstrap to settle
for _i in $(seq 1 15); do
  sleep 2
  if adb logcat -d | grep -Eq "miband_pulseSQLite\.db"; then
    sleep 2
    break
  fi
done

PID="$(adb shell pidof dev.cmwang.mibandpulse | tr -d '\r\n' || true)"
if [ -z "${PID}" ]; then
  echo "::error::MiBand Pulse Android process crashed or exited after launch."
  adb logcat -d > logcat.txt || true
  grep -A 25 "FATAL EXCEPTION" logcat.txt | tail -n 80 || true
  exit 1
fi
echo "App running cleanly with PID=${PID}"

adb logcat -d > logcat.txt
adb logcat -d --pid="${PID}" > app-logcat.txt || cp logcat.txt app-logcat.txt
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui.xml ui.xml >/dev/null 2>&1 || touch ui.xml

echo "--- App PID (${PID}) logcat ---"
cat app-logcat.txt | tail -n 60 || true
echo "-------------------------------"

# 1. Fail on any SQLite / local storage initialization error in our app's process or rendered UI
if grep -Eqi "Unable to Open Local Storage|Queries can be performed using SQLiteDatabase|SQLiteException|Failed to initialize on-device SQLite|MiBand Pulse mobile init failed" app-logcat.txt ui.xml; then
  echo "::error::Android startup / SQLite failure detected!"
  grep -Eni "Unable to Open Local Storage|Queries can be performed using SQLiteDatabase|SQLiteException|Failed to initialize on-device SQLite|MiBand Pulse mobile init failed" app-logcat.txt ui.xml | tail -n 80 || true
  exit 1
fi

# 2. Fail on any fatal uncaught crash for our package
if grep -A 5 "FATAL EXCEPTION" logcat.txt | grep -q "dev.cmwang.mibandpulse"; then
  echo "::error::Android FATAL EXCEPTION in dev.cmwang.mibandpulse!"
  grep -A 25 "FATAL EXCEPTION" logcat.txt | tail -n 80 || true
  exit 1
fi

# 3. Verify Capacitor BridgeActivity started and our on-device SQLite database actually opened
if ! grep -Eq "Starting BridgeActivity" app-logcat.txt; then
  echo "::error::Capacitor BridgeActivity did not log startup in app PID logcat."
  exit 1
fi

if ! grep -Eq "miband_pulseSQLite\.db" app-logcat.txt; then
  echo "::error::CapacitorSQLite did not open miband_pulseSQLite.db during startup."
  exit 1
fi

# 4. On AOSP userdebug emulators where adb root is available, directly verify SQLite WAL & schema_version
EXPECTED_SCHEMA_VER="$(sed -nE 's/^export const SCHEMA_VERSION = ([0-9]+);/\1/p' packages/core/src/storage/schema.ts 2>/dev/null | head -n 1 || true)"
if [ -z "${EXPECTED_SCHEMA_VER}" ]; then
  EXPECTED_SCHEMA_VER="$(sed -nE 's/^const TARGET_SCHEMA_VERSION = ([0-9]+);/\1/p' packages/mobile/src/native/sqliteStore.ts 2>/dev/null | head -n 1 || true)"
fi
if [ -z "${EXPECTED_SCHEMA_VER}" ]; then
  echo "::error::Could not resolve SCHEMA_VERSION from packages/core/src/storage/schema.ts"
  exit 1
fi

SQLITE_VERIFIED=0
if [ "${HAS_ADB_ROOT}" -eq 1 ]; then
  DB_PATH="/data/user/0/dev.cmwang.mibandpulse/databases/miband_pulseSQLite.db"
  if adb shell "[ -f '${DB_PATH}' ]" >/dev/null 2>&1; then
    if adb shell "command -v sqlite3" >/dev/null 2>&1; then
      JOURNAL="$(adb shell "sqlite3 '${DB_PATH}' 'PRAGMA journal_mode;'" | tr -d '\r\n')"
      SCHEMA_VER="$(adb shell "sqlite3 '${DB_PATH}' \"SELECT value FROM kv_store WHERE key='schema_version';\"" | tr -d '\r\n')"
      echo "On-device SQLite verified: journal_mode=${JOURNAL}, schema_version=${SCHEMA_VER}"
      if ! echo "${JOURNAL}" | grep -qi "^wal$"; then
        echo "::error::Expected SQLite journal_mode=wal, got '${JOURNAL}'"
        exit 1
      fi
      if [ "${SCHEMA_VER}" != "${EXPECTED_SCHEMA_VER}" ]; then
        echo "::error::Expected SQLite schema_version=${EXPECTED_SCHEMA_VER}, got '${SCHEMA_VER}'"
        exit 1
      fi
      SQLITE_VERIFIED=1
    else
      echo "::warning::sqlite3 binary not found on emulator; cannot inspect SQLite WAL/schema directly."
    fi
  else
    echo "::error::Expected SQLite DB file not found at ${DB_PATH}."
    exit 1
  fi
fi

if [ "${SQLITE_VERIFIED}" -ne 1 ]; then
  if [ "${CI:-}" = "true" ]; then
    echo "::error::On-device SQLite WAL & schema_version verification did not run in CI (HAS_ADB_ROOT=${HAS_ADB_ROOT})."
    exit 1
  fi
  echo "::warning::Skipped direct SQLite WAL/schema verification (requires userdebug emulator with adb root + sqlite3)."
fi

echo "Android emulator smoke test PASSED (process alive, BridgeActivity + miband_pulseSQLite.db initialized cleanly)."
