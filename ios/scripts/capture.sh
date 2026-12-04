#!/bin/zsh
# Screenshots of every tab (and Connect) for review gates.
#
#   scripts/capture.sh <out dir> <simulator udid> [text size]
#
# Installs the last Debug build (build/dd), then for Day and Night launches the demo on each tab and
# saves <out dir>/<device>-<day|night>[-<text size>]-<screen>.png. Text size is a simctl content size
# (for example "large" or "accessibility-extra-extra-extra-large"); the default leaves it alone.
# It changes the simulator's appearance and text size while it runs and puts them back at the end.
set -euo pipefail

out="${1:?out dir}"; udid="${2:?simulator udid}"; size="${3:-}"
app="${TETHR_APP:-build/dd/Build/Products/Debug-iphonesimulator/Tethr.app}"
bundle="com.wandr.tethr.ios"
cd "$(dirname "$0")/.."
[[ -d "$app" ]] || { echo "no build at $app; build first"; exit 1; }
mkdir -p "$out"

device=$(xcrun simctl list devices | grep "$udid" | sed -E 's/^ *(.*) \(.*\) \(.*\) *$/\1/' | tr ' ()' '-__' | tr -s '-' | sed 's/-$//')
was_appearance=$(xcrun simctl ui "$udid" appearance)
was_size=$(xcrun simctl ui "$udid" content_size)
restore() { xcrun simctl ui "$udid" appearance "$was_appearance"; xcrun simctl ui "$udid" content_size "$was_size"; xcrun simctl status_bar "$udid" clear >/dev/null 2>&1 || true; }
trap restore EXIT

xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1 || true   # a fresh install shows Connect
xcrun simctl install "$udid" "$app"
# A fixed status bar, so captures differ only where the app does.
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 --dataNetwork wifi >/dev/null 2>&1 || true
[[ -n "$size" ]] && xcrun simctl ui "$udid" content_size "$size"
suffix=${size:+-$size}

shot() { # name, launch args...
  local name="$1"; shift
  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1 || true
  xcrun simctl launch "$udid" "$bundle" "$@" >/dev/null
  sleep 4
  xcrun simctl io "$udid" screenshot --type=png "$out/$device-$look$suffix-$name.png" >/dev/null 2>&1
  echo "$out/$device-$look$suffix-$name.png"
}

# Connect first: once the demo has run, the app remembers it and starts there.
for look in light dark; do
  xcrun simctl ui "$udid" appearance "$look"; look=${look/light/day}; look=${look/dark/night}
  shot connect
done
for look in light dark; do
  xcrun simctl ui "$udid" appearance "$look"; look=${look/light/day}; look=${look/dark/night}
  for tab in chat needs team analytics more; do shot "$tab" -demo -tab "$tab"; done
done
xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1 || true
