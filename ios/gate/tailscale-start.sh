#!/bin/zsh
# Moves the phone gate onto your own Tailscale network: the tethr app then reaches tethr at a private
# https address only your signed-in devices can see. Nothing is on the public internet, and the
# traffic is encrypted end to end. The gate (password + approved phone + the app's own routes) stays
# in front of tethr as a second lock.
#
# Before running it: install Tailscale on this Mac and on the iPhone and sign in to the same account
#   (Mac: `brew install --cask tailscale-app`, or the Mac App Store), and in the Tailscale admin
#   console (DNS page) turn on MagicDNS and HTTPS certificates.
# Usage: gate/tailscale-start.sh            (stops the ngrok tunnel; pass --keep-ngrok to keep both)
set -euo pipefail
here=${0:A:h}
state=$HOME/.tethr-phone-gate
port=3210
mkdir -p "$state" && chmod 700 "$state"

ts=$(command -v tailscale || true)
[[ -z $ts && -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]] && ts=/Applications/Tailscale.app/Contents/MacOS/Tailscale
[[ -n $ts ]] || { echo "Tailscale isn't installed. Install it (brew install --cask tailscale-app), sign in, then run this again."; exit 1; }

status=$("$ts" status --json 2>/dev/null || true)
backend=$(print -r -- "$status" | /usr/bin/python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("BackendState",""))
except Exception: print("")')
[[ $backend == Running ]] || { echo "Tailscale isn't signed in and running on this Mac (state: ${backend:-unknown}). Open Tailscale, sign in, then run this again."; exit 1; }
host=$(print -r -- "$status" | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
[[ $host == *.ts.net ]] || { echo "No MagicDNS name yet ($host). Turn on MagicDNS in the Tailscale admin console (DNS page)."; exit 1; }

[[ -f $state/password.hash ]] || node "$here/phone-gate.mjs" set-password

hosts=$host
if [[ ${1:-} == --keep-ngrok && -f $state/ngrok.pid ]]; then
  ngrok_host=$(curl -s http://127.0.0.1:4040/api/tunnels 2>/dev/null | /usr/bin/python3 -c 'import json,sys
try: print(next(t["public_url"] for t in json.load(sys.stdin)["tunnels"] if t["public_url"].startswith("https://"))[8:])
except Exception: pass' || true)
  [[ -n $ngrok_host ]] && hosts="$host,$ngrok_host"
  "$here/stop.sh" gate >/dev/null 2>&1 || true
else
  "$here/stop.sh" >/dev/null 2>&1 || true
fi

# Private https on the tailnet only. `serve`, never `funnel` (funnel would make it public).
if ! "$ts" serve --bg --https=443 "http://127.0.0.1:$port"; then
  echo "Tailscale couldn't serve https. In the admin console (DNS page), turn on HTTPS certificates, then run this again."
  exit 1
fi

nohup node "$here/phone-gate.mjs" serve "$hosts" "$port" > "$state/gate.out" 2>&1 &
echo $! > "$state/gate.pid"
disown
echo "$host" > "$state/tailscale-host"

/bin/sleep 1
code=$(curl -s -o /dev/null -w "%{http_code}" "https://$host/api/health" || true)
echo "Phone gate is on your tailnet at https://$host (a request from outside the app answered $code; 403 is right)."
# The phone has a key per address, so it is approved again for this one: the first phone to sign in
# within 30 minutes.
node "$here/phone-gate.mjs" enroll 30 >/dev/null
echo "On the iPhone: open Tailscale and sign in to the same account. Then, within 30 minutes, in tethr:"
echo "More, Settings, Switch server, Leave; connect to https://$host with Password gate, user mark,"
echo "the same password (node $here/phone-gate.mjs copy-password puts it on the clipboard)."
echo "To keep the gate running after a restart: gate/keep-running.sh install"
