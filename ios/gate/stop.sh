#!/bin/zsh
# Closes the phone gate. tethr itself keeps running.
# Usage: gate/stop.sh [gate] [ngrok] [tailscale]    (no names: all three)
#   gate       the gate process this folder's scripts started
#   ngrok      its ngrok tunnel
#   tailscale  the private https address on your tailnet (`tailscale serve`), so nothing that later
#              listens on the gate's port is on the tailnet without the gate in front of it
# A gate kept running at login is stopped with: gate/keep-running.sh remove
state=$HOME/.tethr-phone-gate
parts=(${@:-gate ngrok tailscale})

stop_pid() { # name, what its command line must contain
  local f=$state/$1.pid pid cmd
  [[ -f $f ]] || return 0
  pid=$(<"$f")
  cmd=$(ps -p "$pid" -o command= 2>/dev/null)
  # Only the process the scripts started: after a restart the same number can be something else.
  if [[ -n $cmd && $cmd == *"$2"* ]]; then kill "$pid" && echo "stopped $1 ($pid)"; fi
  rm -f "$f"
}

(( ${parts[(Ie)gate]} )) && stop_pid gate "phone-gate.mjs serve"
(( ${parts[(Ie)ngrok]} )) && stop_pid ngrok "ngrok http"
if (( ${parts[(Ie)tailscale]} )) && [[ -f $state/tailscale-host ]]; then
  ts=$(command -v tailscale || true)
  [[ -z $ts && -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]] && ts=/Applications/Tailscale.app/Contents/MacOS/Tailscale
  [[ -n $ts ]] && "$ts" serve --https=443 off >/dev/null 2>&1 && echo "stopped the tailnet address"
fi
if launchctl print "gui/$UID/com.wandr.tethr-phone-gate" >/dev/null 2>&1; then
  echo "The gate is also kept running at login; stop that with: gate/keep-running.sh remove"
fi
exit 0
