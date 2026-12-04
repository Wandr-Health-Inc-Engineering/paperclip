#!/bin/zsh
# Opens the phone gate to the internet through ngrok, so the tethr app works away from home.
# tethr itself stays on 127.0.0.1:3100; only the gate (password + approved phone + the app's own
# routes) is reachable. Survives closing the terminal; stop it with gate/stop.sh.
# Usage: gate/ngrok-start.sh [enroll-minutes]   (opens enrollment for a new phone if given)
set -euo pipefail
here=${0:A:h}
state=$HOME/.tethr-phone-gate
port=3210
mkdir -p "$state" && chmod 700 "$state"

[[ -f $state/password.hash ]] || { echo "No password yet: node $here/phone-gate.mjs set-password"; exit 1; }
curl -sf -o /dev/null http://127.0.0.1:3100/api/health || echo "Warning: tethr isn't answering on 127.0.0.1:3100 yet."

if launchctl print "gui/$UID/com.wandr.tethr-phone-gate" >/dev/null 2>&1; then
  echo "The gate is kept running at login for Tailscale (gate/keep-running.sh). Remove that first: gate/keep-running.sh remove"
  exit 1
fi
"$here/stop.sh" gate ngrok >/dev/null 2>&1 || true

# --inspect=false: ngrok's local inspector (127.0.0.1:4040) would otherwise keep every request,
# password and phone key included, where any program on this Mac could read and replay them.
# The same address every time (your account's own ngrok domain), so the phone never needs a new one.
url_args=()
if [[ -f $state/ngrok-host ]]; then
  saved_host=$(cat -- "$state/ngrok-host")
  [[ -n $saved_host ]] && url_args=(--url "https://$saved_host")
fi
nohup ngrok http "127.0.0.1:$port" "${url_args[@]}" --inspect=false --log=stdout > "$state/ngrok.log" 2>&1 &
echo $! > "$state/ngrok.pid"
disown

url=""
for _ in {1..40}; do
  url=$(curl -s http://127.0.0.1:4040/api/tunnels 2>/dev/null | /usr/bin/python3 -c 'import json,sys
try: print(next(t["public_url"] for t in json.load(sys.stdin)["tunnels"] if t["public_url"].startswith("https://")))
except Exception: pass' || true)
  [[ -n $url ]] && break
  /bin/sleep 0.5
done
[[ -n $url ]] || { echo "ngrok didn't come up; see $state/ngrok.log"; exit 1; }
host=${url#https://}
echo "$host" > "$state/ngrok-host"

nohup node "$here/phone-gate.mjs" serve "$host" "$port" > "$state/gate.out" 2>&1 &
echo $! > "$state/gate.pid"
disown

[[ -n ${1:-} ]] && node "$here/phone-gate.mjs" enroll "$1"
echo "Phone gate is open at $url"
echo "In the app: Server address $url, Sign-in \"Password gate\", user mark, the gate password."
