#!/usr/bin/env bash
# Connect the Steam Frame to this machine's dev server and its browser's debugger.
#   - reverse tunnel: the Frame's localhost:5173 is this machine's Vite (localhost counts as a
#     secure context, so WebXR works without TLS);
#   - forward tunnel: this machine's 127.0.0.1:9222 is the Frame Chromium's DevTools port.
# Start `npm run dev` here first, and "WebXR Browser" from the Frame's Steam library (it opens with
# --remote-debugging-port=9222). Then: uv run tools/frame/cdp.py open http://localhost:5173/
set -euo pipefail
FRAME="${DECKARD_FRAME:-steamos@192.168.1.16}"
exec ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -R 5173:127.0.0.1:5173 -L 9222:127.0.0.1:9222 "$FRAME"
