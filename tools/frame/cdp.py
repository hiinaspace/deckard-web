# /// script
# requires-python = ">=3.11"
# dependencies = ["websockets>=13"]
# ///
"""Drive a Chromium over the DevTools protocol (the Steam Frame's, through tools/frame/up.sh).

  uv run tools/frame/cdp.py tabs
  uv run tools/frame/cdp.py open http://localhost:5173/
  uv run tools/frame/cdp.py eval "navigator.xr.isSessionSupported('immersive-vr')"
  uv run tools/frame/cdp.py console            # stream console and exceptions until ^C
  uv run tools/frame/cdp.py shot out.png       # 2D page screenshot (not the headset view)

DECKARD_CDP overrides the endpoint (default http://127.0.0.1:9222).
"""
import asyncio, base64, json, os, sys, urllib.request

import websockets

BASE = os.environ.get("DECKARD_CDP", "http://127.0.0.1:9222")


def tabs():
    return [t for t in json.load(urllib.request.urlopen(f"{BASE}/json")) if t["type"] == "page"]


async def session():
    page = tabs()[0]
    ws = await websockets.connect(page["webSocketDebuggerUrl"].replace("localhost", "127.0.0.1"), max_size=None)
    n = 0

    async def call(method, params=None):
        nonlocal n
        n += 1
        me = n
        await ws.send(json.dumps({"id": me, "method": method, "params": params or {}}))
        while True:
            r = json.loads(await ws.recv())
            if r.get("id") == me:
                if "error" in r:
                    raise SystemExit(f"{method}: {r['error']}")
                return r["result"]

    return ws, call


async def main(argv):
    cmd, args = (argv[0], argv[1:]) if argv else ("tabs", [])
    if cmd == "tabs":
        for t in tabs():
            print(t["id"], t["url"], t.get("title", ""))
        return
    ws, call = await session()
    if cmd == "open":
        await call("Page.navigate", {"url": args[0]})
    elif cmd == "eval":
        r = await call("Runtime.evaluate", {"expression": args[0], "awaitPromise": True, "returnByValue": True})
        print(json.dumps(r.get("result", {}).get("value", r), indent=1))
    elif cmd == "shot":
        r = await call("Page.captureScreenshot", {"format": "png"})
        open(args[0] if args else "frame.png", "wb").write(base64.b64decode(r["data"]))
    elif cmd == "console":
        await call("Runtime.enable")
        async for raw in ws:
            m = json.loads(raw)
            if m.get("method") == "Runtime.consoleAPICalled":
                p = m["params"]
                print(p["type"], *[a.get("value", a.get("description", "")) for a in p["args"]], flush=True)
            elif m.get("method") == "Runtime.exceptionThrown":
                print("EXCEPTION", m["params"]["exceptionDetails"].get("exception", {}).get("description"), flush=True)
    else:
        raise SystemExit(__doc__)
    await ws.close()


asyncio.run(main(sys.argv[1:]))
