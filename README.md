# deckard-web

A WebXR card table for Magic: the Gathering, in the browser: paste a decklist, then draw, tap,
spread, shuffle and flip cards with your hands. Works with VR controllers, hand tracking, or a
mouse on a flat screen. A port of the interaction ideas from
[deckard](https://github.com/hiinaspace/deckard) (a VRChat world) to the web, so it is easy to
try and to hack on. Single player for now; peer-to-peer multiplayer is planned.

## Controls

**VR.** Point with your fingertip; the cursor sits on whatever you touch.
- *Trigger* acts on one card: draw the top card of a deck, pick up a card, quick-click to tap or
  untap. Quick-click a double-faced card held in your other hand to flip it.
- *Grip* acts on groups: pick up a whole deck. Grip one deck with both hands and pull apart to
  spread it out; push together to stack it again. Shake a gripped deck to shuffle.
- Release a single card on another single card to start a fan; each card added to a one-row fan
  widens it, so drawing into a card held in the other hand fans out like a hand of cards.
- Release a card over a deck to put it on top. Turn a card face-down before setting it on the
  table to place it face-down.
- Hovering a face-up card shows a large preview. Shake a double-faced card held upright to
  transform it (or point at the button above its preview and pull the other trigger).
- Beside the mat are three bags: *Counters*, *Dice* and *Notes*. Trigger on a bag takes one
  item; drop an item back on its bag to put it away. Grip a bag to move it. A life counter (20) starts by the mat.
  - *Counter:* hold it in one hand, pull the other trigger and move that hand up or down;
    each 2 cm is +1 or -1.
  - *Dice:* drop dice on dice to group them (up to 8); trigger on a group with an empty hand
    plucks one out. Grip a group and let go with a flick to throw it: the dice fly, bounce and settle with real
    physics (Rapier), and pick up into a neat group again when set down.
  - *Note:* a blank card to draw on. Hold it in one hand and draw on it with the other
    fingertip while pulling the trigger (the note holds still while you draw). Grip it with
    both hands to resize it.
- Grip with both hands on nothing to grab the world: a ghost of the table follows your hands
  (move and turn), and letting go of a grip moves the table there.
- The menu button (X/Y or A/B) opens a menu above that hand; point at it with the other hand and
  pull the trigger. It has card and preview size, deck loading, clear table, debug view, sound,
  card sharpness (mip bias), card filter (4× supersampled or 1×), preview as an XR
  layer or mesh, foveation, VR resolution and exit.

**Desktop.** The mouse is one hand: left click = trigger, right click = grip, Q = switch hands
(the other one stays where it is and keeps holding), wheel = lift the hand, M = the same menu
laid on the table, G = debug view (also `?debug`).

**Multiplayer (early).** *Host online* in the side panel makes an invite link (a random room
and password over [Trystero](https://github.com/dmotz/trystero)'s public Nostr signaling; play
itself is a direct WebRTC data channel). Whoever opens it joins at the next seat round the
table, up to four. Everyone can move and use everything; only cards from different players'
decks refuse to merge. The host's table is the truth: each player's own moves show at once and
settle when the host confirms them. *Mirror match* (side panel or menu) seats a clone across
the table whose hands are yours turned half round, playing copies of your decks, to try it all
alone (`?mirror&lag=120` adds lag each way). Two tabs of one browser can share a table with
`?room=NAME&host` and `?room=NAME`. Hidden information isn't hidden yet: every player's
browser has the whole table.

Card images and Scryfall lookups are cached in the browser, so reloading a deck is offline-fast.

## Run it

Play it at <https://hiinaspace.github.io/deckard-web/> (built from `main` on every push).


```sh
npm install
npm run dev     # then open http://127.0.0.1:5174
```

Add `?offline` to use a built-in test deck with no network. In a headset browser, open the page
over `localhost` (for example with an `ssh -R` tunnel) or HTTPS; WebXR needs a secure context.

Card data and images © Wizards of the Coast, via [Scryfall](https://scryfall.com). Not affiliated
with or endorsed by either. Code is public domain (Unlicense).

Table, playmat and floor textures are CC0 from Poly Haven; see `public/textures/LICENSE.md`.

## Other games: packs and card sources

Besides Magic decklists (Scryfall), Deckard opens:
- **Packs**: a `pack.json` with card art, card size, decks and board-game pieces (`.glb` meshes or
  simple shapes with the orientations they rest in), hosted or as a `.zip`. Format: `docs/packs.md`.
  Built in: *Hanafuda* (48 cards for koi-koi) and *Checkers* (a board, men and pawns).
- **Card Game Simulator games** (`cgs.json`): another game's cards, images and decks from its own
  site. *Playing cards* opens CGS's standard deck.
- **Cockatrice files**: decks (`.cod`) and card lists (`cards.xml`); see `docs/packs.md`.

Hanafuda art is the Wikimedia Commons SVG set by Louie Mantia, すけじょ and Spenĉjo, CC BY-SA 4.0;
see `public/packs/hanafuda/LICENSE.md`. The sampler's meshes come from `tools/make-sampler.py`.
