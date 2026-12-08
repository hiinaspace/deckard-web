#!/usr/bin/env bash
# Connect the Steam Frame to this machine's dev server and its browser's debugger.
#   - reverse tunnel: the Frame's localhost:5173 is this machine's Vite (localhost counts as a
#     secure context, so WebXR works without TLS);
#   - forward tunnel: this machine's 127.0.0.1:9222 is the Frame Chromium's DevTools port.
# Start "WebXR Browser" from the Frame's Steam library (it opens with --remote-debugging-port=9222).
# Runs in the foreground until ^C; prints what it set up.
set -euo pipefail
FRAME="${DECKARD_FRAME:-steamos@192.168.1.16}"
if ! curl -s -o /dev/null http://127.0.0.1:5173/; then
  echo "warning: nothing on 127.0.0.1:5173 yet; run 'npm run frame' or the Frame will get a blank page" >&2
fi
if ss -ltn 'sport = :9222' | grep -q LISTEN; then
  echo "127.0.0.1:9222 is already taken (another up.sh?). Stop it first: ss -ltnp 'sport = :9222'" >&2
  exit 1
fi
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -R 5173:127.0.0.1:5173 -L 9222:127.0.0.1:9222 "$FRAME" &
pid=$!
trap 'kill $pid 2>/dev/null' EXIT INT TERM
for _ in $(seq 20); do
  kill -0 $pid 2>/dev/null || { echo "ssh exited; see the error above" >&2; exit 1; }
  ss -ltn 'sport = :9222' | grep -q LISTEN && break
  sleep 0.5
done
echo "tunnels up to $FRAME (Frame localhost:5173 -> here, here 127.0.0.1:9222 -> Frame DevTools)"
if curl -s -m 3 -o /dev/null http://127.0.0.1:9222/json/version; then
  echo "Frame browser debugger reachable. Next: uv run tools/frame/cdp.py open http://localhost:5173/"
else
  echo "Frame browser not answering on 9222; start \"WebXR Browser\" from Steam on the headset" >&2
fi
echo "^C to close."
wait $pid
