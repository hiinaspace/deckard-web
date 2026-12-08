# Agent notes for deckard-web

A WebXR tabletop for Magic: the Gathering (later other card and board games), porting the
interaction core of [deckard](https://github.com/hiinaspace/deckard), a VRChat/Udon prototype.
`docs/plan.md` is the plan: rounds, owner-judged properties, open questions.

The Udon repo was written by early agents. Its *ideas* are the reference (trigger = one card,
grip = groups, fingertip cursor, pull-apart grid, tilt then upright, head-facing preview); its
implementation details, sync workarounds and descriptions are not. Don't port Udon cruft.

## Run and verify

```sh
nix develop            # node 24 + chromium, sets CHROMIUM_PATH
npm install
npm run dev            # http://127.0.0.1:5174  (?offline = fixture deck, no network)
npm run frame          # fixed build on :5173 for the headset; rebuild to update it
npm run build          # tsc + vite
npm run verify         # Playwright gesture tests in ?test mode
SHOTS=1 npx playwright test shots   # renders scripted scenes to shots/ for a human look
```

Without the flake: `nix shell nixpkgs#nodejs_24 nixpkgs#chromium` and export
`CHROMIUM_PATH=$(command -v chromium)`.

Heavy CPU work (big test matrices, long soaks) does not run on the owner's interactive machines
directly; follow the global `cc-jobs` rule (`cc-job`, or `local-job -- <cmd>`). The current suite
is small and fine to run directly.

## Layout and seams

- `src/input.ts`: `InputFrame` is the only thing interaction sees. Backends: `XRInput`
  (controllers or hand tracking), `FlatInput` (`src/flat.ts`, mouse = one hand, Q swaps),
  `ScriptInput` (tests).
- `src/table.ts`: `TableState` + `apply(state, op)`, the pure op applier. All randomness
  (shuffle) is seeded here. This is the future multiplayer lane: ops are what peers send.
- `src/interaction.ts`: gestures -> ops, plus transient poses (held cards, sessions). Runs in
  table space (origin on the table top, +Y up, player at +Z).
- `src/view.ts`: rendering only; rebuilds a decklet's meshes when its `rev` changes.
- `src/main.ts`: the single frame driver (`renderer.setAnimationLoop`; window rAF freezes
  in XR) and the `window.__deckard` test API.
- `src/tune.ts`: every feel constant; override live with `?tune={"clickMs":250}`.

## Test API (`?test`)

`?test` stops the real-time loop; tests advance a virtual clock with `frames(n)`.
`__deckard.hand(name, {tip, trigger, grip, roll, yaw})` sets a scripted hand (tip in table
space); `head(pos)` moves the head and camera; `summary()` returns decklets, hovers, session,
previews and the op log; `cellPos(id, i)` gives a grid cell's table-space center.
Gotcha: a press is read after hover for the same frame, so move the tip, run frames, *then*
press; moving and pressing in one step hovers the destination.

## What agents can't check

Passing tests mean the state machine is right, not that it feels right. Hand feel, preview
legibility, grid readability and scale are the owner's call in a headset; bring screenshots and
a short verdict sheet, not "done". Real WebXR sessions are not exercised by the suite (IWER is a
dev dependency for an XR-path smoke test; not wired yet).

## Steam Frame loop

The Frame runs Chromium (flatpak, aarch64) via `tools/frame/webxr-browser`, added to Steam as
"WebXR Browser", with DevTools on port 9222.

1. `npm run frame` here (a fixed build: editing files doesn't reload the headset's page and
   throw the owner out of VR; rerun it to ship a change). The owner starts "WebXR Browser".
   Develop against `npm run dev` on :5174 meanwhile.
2. `tools/frame/up.sh` (reverse-tunnels 5173, forwards 9222; `DECKARD_FRAME=user@host`).
3. `uv run tools/frame/cdp.py open http://localhost:5173/`, then `cdp.py console` / `eval` /
   `shot` for close feedback. `localhost` is a secure context, so no TLS is needed.

## Card data

Scryfall `/cards/collection` (75 per request, ~2 requests/s), images hotlinked from
`cards.scryfall.io` unmodified, with the WotC/Scryfall credit visible. Scryfall data is for
Magic only; other games bring their own assets. Tests use `?offline` fixture cards.

## Commits

Persona `hiina`; the repo's git hooks check identity and the `Assisted-by:` trailer. This repo
is public: no LAN secrets, no avatar meshes, no decompiled SDK code.
