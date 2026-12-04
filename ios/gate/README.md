# The phone gate

How the tethr iPhone app reaches tethr on this Mac when you're away from home. tethr listens only on
127.0.0.1:3100 and treats every request that reaches it as you, so it is never put on a network
itself. `phone-gate.mjs` is the only door, and it checks every request:

1. **Address.** Only the host it was started for (the Tailscale or ngrok name).
2. **Your phone.** The app makes a random key for each server address on first use. The key stays in
   that phone's keychain (not backed up, not synced) and goes with every request. Only approved phones
   get in, even with the right password. A phone is approved only while enrollment is open, and the
   first one to sign in during that window takes it. A mistyped address never gets the real key.
3. **Password.** User `mark`, 32 random characters (about 185 bits). Only a scrypt hash is on disk.
   Five wrong tries from one address lock that address for 15 minutes. Thirty from anywhere in an hour
   lock every new sign-in for an hour. An approved phone has its own count (five wrong tries lock that
   phone alone), so nobody on the internet can lock you out. A new password ends every sign-in at once.
4. **Only the app's routes.** The environment page, resets, seeding, hooks, file moves and the web
   pages are refused whatever the password. A path must arrive in its plain form (no `..`, no encoded
   slashes), and only the checked path is passed on. The Drive shows tethr's shared folder only.

tethr gets only the headers the app's requests need: never the password, the phone key, cookies or the
caller's address. The phone gets back only what the app reads, gzipped when it's text. A request
over 25 MB is refused before tethr sees it, and an answer over 50 MB is cut off. Secrets live in
`~/.tethr-phone-gate` (mode 700): `password.hash`, `devices.json`, `gate.log` (no secrets in it).

## Tailscale (the way to run it)

Your own private network: the gate gets an https address only your signed-in devices can reach,
and traffic is encrypted end to end. Nothing is on the public internet.

1. Install Tailscale on the Mac (`brew install --cask tailscale-app`) and on the iPhone (App Store),
   and sign in to the same account on both.
2. In the Tailscale admin console, DNS page: turn on MagicDNS and HTTPS certificates.
3. `gate/tailscale-start.sh` (it stops the ngrok tunnel; `--keep-ngrok` keeps both for a while). It
   opens enrollment for 30 minutes: the phone has a new key for the new address.
4. In tethr on the iPhone, within those 30 minutes: More, Settings, Switch server, Leave, then
   connect to the address it printed with Password gate, user `mark`, the same password.
5. `gate/keep-running.sh install` keeps the gate running after a restart (`remove` undoes it).

## ngrok (for tonight)

A public address in front of the same gate. It works anywhere, but anyone can reach the sign-in,
and ngrok decrypts traffic on its own servers. Use Tailscale once it's set up.

- `gate/ngrok-start.sh [enroll-minutes]` opens it; `gate/stop.sh` closes it (and the Tailscale
  address too; `gate/stop.sh gate` stops only the gate). ngrok's local request inspector is off, so
  the password and phone key aren't kept on this Mac.

## Everyday commands

```bash
node gate/phone-gate.mjs copy-password     # the password, to the clipboard (Universal Clipboard to the phone)
node gate/phone-gate.mjs enroll 30         # let one new phone in during the next 30 minutes
node gate/phone-gate.mjs devices           # approved phones
node gate/phone-gate.mjs forget <id|all>   # remove a phone (a lost phone: forget it, then set-password)
node gate/phone-gate.mjs set-password      # a new password; refused from every phone's next request
node --test gate/phone-gate.test.mjs       # the gate's tests
```
