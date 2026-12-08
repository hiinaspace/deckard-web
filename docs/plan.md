# Deckard → WebXR port plan

> Status: draft, 2026-12-07. This supersedes the direction in `godot-port-plan.md`, if S
> agrees. That plan's architecture (three seams, intent ops, analytic hover) carries over
> almost unchanged; only the engine and targets change. Written by Claude from the design
> docs, the old Udon code, the Godot plan, libregloom, and two research passes (web MTG
> clients; LibretroWebXR and the state of WebXR). Sources are at the bottom.

## Why web

- Anyone with a headset can try it from a link, with no install, no VRChat world and no Godot build.
- The dev loop is a Vite hot reload, the code is TypeScript, and logic tests run in Playwright.
  libregloom already has this stack (three.js + Vite + Trystero), so v2 multiplayer can reuse its
  `Link` interface, host journal, seat-filtered snapshots and rewind instead of designing new ones.
- What's lost: the Godot plan's "OpenVR overlay over VRChat" form. A browser can't draw over
  another app. If that matters later, it is a separate Godot/native client against the same op format.

## What to keep from the old Deckard, and what not

The old docs and code came from early agents and were shaped by Udon's limits. Treat
`docs/design/interaction.md` as a description of the *feel*, not a spec, and every constant as a
first guess to re-tune in the headset.

Keep (the core):
- **Trigger acts on single cards, grip acts on groups.** Pluck, tap, DFC flip with trigger;
  pick up, shuffle and spread with grip.
- **Surface-aware fingertip cursor instead of a laser.** The cursor rides the mat or a stack face
  when touching it and floats freely otherwise. Hover goes to the topmost card under the cursor,
  not the first ray hit.
- **Two-hand pull-apart turns a stack into a grid and back.** The grid fills the rectangle between
  your hands, each hand keeps its distance to its edge, and the change has hysteresis.
- **Finger emulation:** the card tilts on pickup and turns upright once when you look at it.
- **Hover preview:** a big head-facing copy of a face-up card, with both faces shown for a DFC and
  nothing shown for a face-down card.
- **Low UI:** no menus for searching, drawing or shuffling.

Drop:
- The five-component cursor split (Cursor, Fingertip, SurfaceTargeter, HoverSelector,
  HandController). It mirrors Udon's one-behaviour-per-concern shape. One pure function per hand,
  `(input, table) → cursor state`, should do it.
- Geometry-shader rendering, `.deckardpack` atlases, the CRDT/LWW database, ID-space
  partitioning, lobby slots, and the held-anchor pool. All of it existed to work around Udon.
- The 1938-line hand controller's implicit state. Write an explicit hand state machine
  (Idle / Pinch / Grip / TwoHand) with the gesture matrix as a table of tests.

## Targets

| Surface | Use | State |
|---|---|---|
| sayu: Chrome 158 (`--enable-features=OpenXR`, sandbox flag) or patched Firefox → WiVRn → Steam Frame | Main dev loop with a real headset | S has tested both |
| sayu: private Monado (null compositor) + Chrome or firefox-openxr, headless | Agent checks with real eye pixels; reuse `~/code/firefox-openxr` and godot-xrprobe's `private_monado()` | Works for Firefox; Chrome not tried |
| Steam Frame, native Chromium (standalone) | "Try it from a link" and S's own untethered play | **Untested**: round 0 checks it |
| Quest Browser | Friends trying it | Not on hand; the most common headset, so keep it working |
| Flat screen (mouse and keyboard) | Trying it without a headset, and agent tests | Built in round 0 |

The flat mode copies LibretroWebXR's pattern: the mouse drives a synthetic hand that fires
the same input events, so the interaction code doesn't know which one it got. It is a real
mode, but it doesn't have to feel good in round 0.

## Stack

- three.js + TypeScript + Vite, raw WebXR through `renderer.xr`. No React-three-fiber,
  `@pmndrs/xr` or Meta IWSDK: the cursor and hover are custom anyway, and libregloom is plain three.js.
- Rapier (`@dimforge/rapier3d-compat`) for dice only. Cards don't use physics.
- IWER (Meta's WebXR emulator runtime) injected in Playwright, for scripted controller tests of
  the gesture logic. It proves logic, not what the headset shows.
- Card art from Scryfall (MTG only; see Card data).

## Architecture: the same three seams

1. **Input source.** Each frame fills a per-hand struct:
   - grip pose, a fingertip pose (grip pose times an offset), and trigger/grip with a click flag
     (press and release under 200 ms);
   - a haptics output.
   - Shared: the head pose.

   Backends: WebXR controllers, the flat-screen synthetic hand, and later WebXR hand tracking
   (index tip as fingertip, pinch as trigger). Handedness and profiles bind late (`inputsourceschange`).
   Losing a controller clears its held item and latches.
2. **Intent ops and a pure applier.** Ops are intents ("draw the top of D", "pluck cell 3 of D",
   "merge H onto the top of D", "shuffle D", "throw dice D", "tap C"), never results. The applier
   holds the randomness and returns a result event, and the interaction code reacts to that
   result. Only discrete state goes through ops. Held poses, resize bounds and dice in flight are
   local transient state. The test: would a late joiner need it?

   This gives save/load and undo now, and makes v2 a move of the applier to the host. That
   matches libregloom's host journal and rewind.
3. **Frame driver.** One `setAnimationLoop` callback runs every stage in a fixed order: input,
   held poses, cursor filter, hover, gestures, layout tweens, render. No component has its own
   loop. Window `requestAnimationFrame` stops during an XR session, so nothing may depend on it.
   Hover is analytic (sphere against each decklet's box, topmost by depth), not raycasts or
   physics overlap.

Rendering stays concrete:
- A single card is a rounded quad.
- A stack is a box whose height grows with the card count, with only its top face textured.
- A grid is N quads laid out on the CPU.
- Hold positions are kept in world space (LibretroWebXR got bitten by parent-local poses when networking).

## Card data and images (MTG)

From the research pass on web MTG clients (arcanetable, phase.rs, Cockatrice, Forge) and Scryfall's docs:

- **Data:** use Scryfall bulk `default_cards` (gzipped JSONL), streamed through
  `DecompressionStream` into IndexedDB and refreshed weekly. Resolve decklists locally by name
  or by set and collector number. Use `/cards/collection` only to fill gaps (2 requests/s, 75 ids each).
- **Images:** hotlink `cards.scryfall.io`, which has no rate limit and sends CORS `*`.
  - Use `normal` (488×680) on the table, `small` for thumbnails, and `large`/`png` only for the
    hovered preview.
  - Decode through `ImageBitmapLoader` in a worker (as arcanetable does), and show a placeholder
    back until the image loads.
  - Cache the bytes with the Cache API, and keep an LRU of GPU textures for cards out of sight.
  - No atlases or KTX2: Scryfall's terms forbid modifying images, and decks are small.
- **Layouts:** switch on `layout`. transform, modal_dfc, double_faced_token and reversible_card
  keep a back image in `card_faces[1]`; split and flip cards are one image rotated in-engine;
  meld and tokens come through `all_parts`. Draw our own generic card back and bundle no WotC assets.
- **Import:** plain `N Name (SET) 123` text first, which covers MTGA, MTGO and most exports. Then
  `.dek`, `.dec` and `.cod`. Moxfield and Archidekt URLs need a small CORS proxy, so they come later.
- **Terms:** don't crop out the artist or copyright line, don't rehost or proxy Scryfall data,
  stay free, and use Scryfall data for MTG only. Other games bring their own art.
- **Legibility:** use high-res textures with mipmaps and anisotropy. WebXR quad layers for the
  preview card are a later improvement on Quest; Linux runtimes support few layer types.

## Beyond MTG (the tabletop-simulator direction)

Design the table model around component kinds instead of MTG: decklet (cards), die, counter,
board, token, notecard. A game is a content pack of components, art and starting layout.
- MTG packs resolve card ids through Scryfall.
- Other packs carry their own images or glTF, like libregloom's `.lgcampaign` archives.

No rules engine, as before. v1 builds the model this way but only loads MTG decklists;
a generic pack loader comes after the feel is proven.

## Multiplayer (v2, sketch)

Host-authoritative over WebRTC, using libregloom's link and transport:
- BroadcastChannel for local tests, and Trystero over Nostr relays for remote play.
- The applier runs on the host. Concurrent draws then give "the next card down", not a
  vanishing card.
- Seat-filtered snapshots hide hands and library order from other players. The host sees
  everything, which fits friends-only trust; no mental poker.
- Held and continuous poses go on a separate unreliable channel, in world space.
- Voice is out of scope (use Discord or similar), and so are avatars beyond hands and head.

## Rounds (v1, single-player)

Each round names the property S judges it by. Agent checks run first, and a headset pass
comes only where feel is the question.

| # | Round | S judges by | Agent gate |
|---|---|---|---|
| 0 | Loop: repo scaffold, HTTPS LAN serve, XR session + flat mode, debug hand cursors, a felt mat, on-screen and remote log | Opens one URL on the Frame (via sayu and natively) and sees both hands track the cursors within a minute | Playwright flat test; private-Monado eye-pixel check (both eyes, cursor near grip) |
| 1 | Cards appear: decklist import → Scryfall → stacks on the mat; surface cursor (filter, surface snap, analytic hover); hover preview | Preview is readable; the cursor "rides" the mat and stack faces without jitter | Pure-function tests for hover and snap; image cache works offline on reload |
| 2 | Gesture core via ops: pluck/draw, place/merge top/bottom, tap, DFC flip, grip pickup, transfer, z-order on drop, 90° snap | A goldfish game (draw seven, play lands, tap) without fighting the controls | Gesture matrix as IWER-scripted tests; applier unit tests |
| 3 | Two-hand session: pull-apart grid, edge-distance resize, collapse hysteresis, shake-to-shuffle | Searching a library by spreading it feels like the old one or better | Layout tests; hysteresis has no flicker on a scripted path |
| 4 | Finger emulation and feel tuning: tilt, upright latch, haptics, sounds | Holding and reading cards feels natural | — (headset pass; constants exposed live in a debug panel) |
| 5 | Dice (Rapier), counters, notecards; save/load from the op snapshot | Dice throws feel good; a saved table reloads exactly | Snapshot round-trip test; dice settle deterministically from a seed |

Round 0 is where the native Steam Frame browser gets its answer. If its Chromium lacks
WebXR or controllers, note it and carry on with WiVRn. That doesn't block anything.

## Open questions (defaults in brackets)

1. Does WebXR replace the Godot plan, with the VRChat-overlay form dropped? [yes]
2. Repo: a new `hiinaspace/deckard-web`, private until round 2 is playable? [yes]
3. Dev serving: an HTTPS dev host on the LAN for the Frame and friends, or `adb reverse` for
   Android-based headsets? [LAN HTTPS via a mkcert cert from sayu]
4. Controllers first, hand tracking later? [yes]
5. Is it worth a cheap round-0 spike on mixed-reality passthrough (a real table as the mat)? [no, after round 4]

## Sources

- Old design: `docs/design/interaction.md`, `alternatives.md`, `godot-port-plan.md`; constants
  pointers are in the Godot plan. One-Euro defaults: `DeckardCursor.cs:17-18` (minCutoff 1.5, beta 0.25).
- libregloom: `src/link.ts`, `src/remote-link.ts`, README (online tables).
- LibretroWebXR (github.com/kblood/LibretroWebXR):
  - `src/XRRafShim.js`: window rAF freezes during an XR session.
  - `src/DesktopControls.js`: the synthetic desktop controller.
  - `src/net/PropTransform.js`: held objects in world space.
  - `GameInputMgr.js`: latch-clear when a controller is lost.
  - Commit 55ad72b: tests that passed while the code threw on a headset.
- Web MTG clients: arcanetable (`src/lib/textureLoaderWorker.ts`, `deckParser.ts`); phase.rs
  (`client/src/services/scryfall.ts`, `deckUrlImport.ts`); Scryfall docs (rate-limits,
  bulk-data, images, layouts).
- WebXR on Linux: S's vault report `reports/webxr-linux-2026-12/report.md`; `~/code/firefox-openxr`.
