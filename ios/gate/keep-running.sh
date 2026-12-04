#!/bin/zsh
# Keeps the phone gate running: starts it at login and restarts it if it stops (a LaunchAgent for
# this user only). It serves the hosts saved by the last start (the Tailscale name).
# Usage: gate/keep-running.sh install | remove | status
set -euo pipefail
here=${0:A:h}
state=$HOME/.tethr-phone-gate
label=com.wandr.tethr-phone-gate
plist=$HOME/Library/LaunchAgents/$label.plist
node=$(command -v node)

case ${1:-status} in
  install)
    [[ -f $state/tailscale-host ]] || { echo "Run gate/tailscale-start.sh first (it saves the address to serve)."; exit 1; }
    host=$(<"$state/tailscale-host")
    "$here/stop.sh" gate >/dev/null 2>&1 || true
    mkdir -p "$HOME/Library/LaunchAgents"
    # Written by plistlib, so no path or name can break the file.
    /usr/bin/python3 - "$plist" "$label" "$node" "$here/phone-gate.mjs" "$host" "$state/gate.out" <<'PY'
import plistlib, sys
plist, label, node, gate, host, out = sys.argv[1:]
with open(plist, "wb") as f:
    plistlib.dump({
        "Label": label,
        "ProgramArguments": [node, gate, "serve", host, "3210"],
        "RunAtLoad": True,
        "KeepAlive": True,
        "StandardOutPath": out,
        "StandardErrorPath": out,
    }, f)
PY
    launchctl bootout "gui/$UID/$label" 2>/dev/null || true
    launchctl bootstrap "gui/$UID" "$plist"
    echo "The phone gate now starts at login for https://$host. Remove with: gate/keep-running.sh remove"
    ;;
  remove)
    launchctl bootout "gui/$UID/$label" 2>/dev/null || true
    rm -f "$plist"
    echo "Removed. The gate no longer starts by itself."
    ;;
  status)
    launchctl print "gui/$UID/$label" >/dev/null 2>&1 && echo "Running at login." || echo "Not set to run at login."
    ;;
esac
