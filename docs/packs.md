# Deckard packs

A pack is a `pack.json` plus the files it names (card images, a back, `.glb` meshes). Open one by
URL (the **Cards from** box, or `?pack=<url>`), or load a `.zip` with **Load pack…** or by dropping
it on the page.

- **Hosted** (a URL to `pack.json`): paths resolve against that URL, so everyone at the table can
  fetch the same files. The server must allow cross-origin requests (GitHub Pages does).
- **Zipped**: `pack.json` at the top of the zip or inside one top folder. Its files stay in your
  browser, so other players see placeholders. Host the pack to share it.

Built-in examples: [`public/packs/hanafuda/pack.json`](../public/packs/hanafuda/pack.json) (48 cards, its own
card size) and [`public/packs/sampler/pack.json`](../public/packs/sampler/pack.json) (a `.glb` board and pawns, disc men).

## pack.json

```jsonc
{
  "format": "deckard-pack/1",          // required
  "id": "hanafuda",                    // letters, digits, . _ -; prefixes every card and piece key
  "name": "Hanafuda",
  "license": "CC BY-SA 4.0",           // shown nowhere yet; say what the files are under
  "credit": "Art: …",                  // shown when the pack is opened
  "cardSize": [53.7, 88],              // mm; default 63 × 88
  "back": "card-back.svg",             // default back for every card
  "cards": [
    { "id": "january-hikari", "name": "Crane and Sun", "img": "january-hikari.svg" },
    { "id": "dfc", "name": "Two faces", "faces": [{ "name": "Front", "img": "a.png" }, { "name": "Back side", "img": "b.png" }] },
    { "id": "big", "name": "Oversized", "img": "big.png", "size": [88, 126], "back": "big-back.png" }
  ],
  "decks": [                           // what goes on the table; none = one deck of every card
    { "name": "Koi-koi", "cards": ["january-hikari", "…"], "faceUp": false, "shuffle": true },
    { "cards": { "dfc": 2, "big": 1 } }  // or id → copies
  ],
  "pieces": [
    { "id": "board", "name": "Board", "mesh": "board.glb" },
    { "id": "red", "name": "Red man", "shape": "disc", "size": [30, 7, 30], "color": "#a3242d", "rests": ["+y", "-y"], "count": 12 },
    { "id": "pawn", "name": "Pawn", "mesh": "pawn.glb", "rests": ["+y", "+x"], "count": 4 }
  ]
}
```

Images: anything the browser decodes (PNG, JPEG, WebP, AVIF, SVG). Art whose shape differs from
the card's by more than 3% is centred on black rather than stretched; set `cardSize` to the art's
shape to avoid that. Cards of different sizes never merge into one stack.

### Pieces

A piece is a `.glb` mesh (glTF 2.0 binary: +Y up, metres; `scale` multiplies it) or a simple
`shape` (`disc`, `cube` or `pawn`, sized by `size` in mm as width, height, depth, coloured by
`color`). A `.gltf` with external buffers only works when hosted, not zipped.

`rests` lists the model axes that can point up when the piece lies on the table: `"+y"` is as
authored, `"-y"` upside down, `"+x"` on its side, and so on (default `["+y"]`). Pieces of one type
group like dice (up to 8; trigger plucks one out), set down square to the table, and turn over
to the rest facing the other way. A rest list that includes each rest's opposite (a coin's
`["+y", "-y"]`, a cube's six) turns over exactly; otherwise a piece lands in its nearest rest (an
upright pawn turned over lies on its side). Pieces aren't thrown. A piece wider than 15 cm (a
board) is put in the middle of the table; the rest go in a row in front of you, `count` of each.

## Card Game Simulator games

The same box opens a Card Game Simulator game file (`cgs.json`,
[spec](https://github.com/finol-digital/FinolDigital.Cgs.Json)): its cards become the source for
**Load decklist**, and its first ready-made deck goes on the table. **Playing cards** opens CGS's
standard deck. Read: `allCardsUrl` (GET, or POST with `allCardsUrlPostBodyContent`, paged with
`allCardsUrlPageIdentifier` and a fixed or response-read page count), `cardDataIdentifier`,
`cardIdIdentifier`, `cardNameIdentifier`, `cardSetIdentifier`, `cardImageProperty`, `cardImageUrl`
(with `{cardId}`, `{cardName}`, `{cardSet}`, `{cardImageFileType}` or any card property path),
`cardBackImageUrl`, `cardSize` and `deckUrls` (text decks). Not read yet: cards listed only in
`allSetsUrl`, zipped or wrapped card lists, request headers, per-card backs, decks in other formats.

## Cockatrice decks and card lists

[Cockatrice](https://github.com/Cockatrice/Cockatrice) files open with **Load pack…** or by dropping
them on the page, one at a time. A card list also opens by URL in the same box as above (its server
must allow cross-origin requests). Both are read as UTF-8.

- **Decks (`.cod`)**: the `main` zone loads from the current card source, as if typed into
  **Load decklist**, with each card's printing when the file gives a set and collector number.
  Sideboard, maybeboard and token cards stay out; the status line counts them. Not read: the deck's
  name, comments, tags, format, banner and playmat cards, and sideboard plans.
- **Card lists (`cards.xml`, versions 3 and 4)**: the list becomes the source for **Load decklist**
  and `.cod` decks; nothing goes on the table. Read: each card's `name`, and its `set` entries'
  `picurl` (or `picURL`). A card in several sets is one card, with the first `http(s)` picture;
  relative picture URLs work only when the list was opened by URL. A card with no picture shows its
  name. Names match whatever their case. Not read: rules text and properties, set details,
  `related` cards (so two-faced cards are separate cards), localized names, `uuid`/`muid` (Cockatrice
  can look pictures up from those; Deckard doesn't), and sideways or upside-down layouts.
