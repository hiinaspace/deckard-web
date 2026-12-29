import type { DeckLine } from './cards';
import { resolveByName, type CardSource } from './sources';
import type { CardDef } from './table';

// Cockatrice's two XML files: decks (.cod) and card lists (cards.xml, versions 3 and 4).
// The format was read from these files of https://github.com/Cockatrice/Cockatrice (GPL; nothing
// is copied from them):
//   docs/xsd/deck.xsd, docs/xsd/cards_v3.xsd, docs/xsd/cards_v4.xsd
//   libcockatrice_deck_list/libcockatrice/deck_list/deck_list.cpp, deck_list_node_tree.cpp,
//     tree/inner_deck_list_node.{h,cpp} (zone names, and the printing attributes deck.xsd omits)
//   libcockatrice_card/libcockatrice/card/database/parser/cockatrice_xml_3.cpp, cockatrice_xml_4.cpp
//   cockatrice/src/interface/card_picture_loader/card_picture_to_load.cpp (picURL is a plain URL)

/** More cards than this in one deck is a broken file, and would hang the page. */
const MAX_DECK = 10000;

function parseXml(text: string, root: string): Element {
  const doc = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ''), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('not well-formed XML');
  const el = doc.documentElement;
  if (el.localName !== root) throw new Error(`the root element is <${el.localName}>, not Cockatrice's <${root}>`);
  return el;
}

const kids = (el: Element, name: string) => [...el.children].filter(c => c.localName === name);
const textOf = (el: Element, name: string) => kids(el, name)[0]?.textContent?.trim() ?? '';

export interface CodDeck {
  /** The main deck. */
  lines: DeckLine[];
  /** Copies left out: in the sideboard, and in any other zone (maybeboard, tokens). */
  sideboard: number;
  other: number;
}

/** A Cockatrice deck file. Throws when it isn't one, or has no main deck. */
export function parseCod(xml: string): CodDeck {
  const deck: CodDeck = { lines: [], sideboard: 0, other: 0 };
  let total = 0;
  for (const zone of kids(parseXml(xml, 'cockatrice_deck'), 'zone')) {
    const where = zone.getAttribute('name');
    for (const c of zone.getElementsByTagName('card')) {
      const name = c.getAttribute('name')?.trim(), count = Math.floor(Number(c.getAttribute('number') ?? 1));
      if (!name || !(count > 0)) continue;
      if (where === 'side') { deck.sideboard += count; continue; }
      if (where !== 'main') { deck.other += count; continue; }
      total += count;
      if (total > MAX_DECK) throw new Error(`more than ${MAX_DECK} cards in the main deck`);
      const line: DeckLine = { count, name };
      // The chosen printing, when it is one a typed "(SET) 123" could say.
      const set = c.getAttribute('setShortName') ?? '', num = c.getAttribute('collectorNumber') ?? '';
      if (/^[A-Za-z0-9]{2,6}$/.test(set) && /^[\w★-]+$/.test(num)) { line.set = set.toLowerCase(); line.num = num; }
      deck.lines.push(line);
    }
  }
  if (!deck.lines.length) throw new Error(`no cards in the main deck${leftOut(deck)}`);
  return deck;
}

/** "; 15 sideboard cards left out", or nothing. */
export function leftOut({ sideboard, other }: CodDeck) {
  const n = (k: number, what: string) => (k ? `; ${k} ${what}card${k === 1 ? '' : 's'} left out` : '');
  return n(sideboard, 'sideboard ') + n(other, 'maybeboard or token ');
}

/** Decklist lines as text, for the decklist box. */
export const deckLinesText = (lines: DeckLine[]) =>
  lines.map(l => `${l.count} ${l.name}${l.set && l.num ? ` (${l.set.toUpperCase()}) ${l.num}` : ''}`).join('\n');

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * A Cockatrice card list as a card source. `from`: the URL it came from (relative picture URLs
 * resolve against it) or the name of a dropped file. Throws when it isn't one, or is empty.
 */
export function cockatriceSource(xml: string, from: string): CardSource {
  const root = parseXml(xml, 'cockatrice_carddatabase');
  const version = root.getAttribute('version');
  if (version !== '3' && version !== '4') throw new Error(`card list version ${version ?? '(none)'}; only 3 and 4 are read`);
  const base = /^https?:/i.test(from) ? from : undefined;
  const picture = (set: Element) => {
    // v3 says picURL; v4 says picurl but still allows picURL.
    const u = (set.getAttribute('picurl') || set.getAttribute('picURL') || '').trim();
    if (!u) return undefined;
    try {
      const abs = new URL(u, base);
      return /^https?:$/.test(abs.protocol) ? abs.href : undefined;
    } catch { return undefined; } // relative, in a dropped file
  };

  const stem = (from.split(/[?#]/)[0].split('/').pop() ?? '').replace(/\.xml$/i, '');
  const name = !stem || /^cards$/i.test(stem) ? 'Cockatrice list' : stem;
  // Two lists may both be called cards.xml, and textures are cached by card key.
  const id = `cockatrice:${hash(from + xml)}`;

  const cards = new Map<string, CardDef>();
  for (const c of kids(root, 'cards').flatMap(e => kids(e, 'card'))) {
    const cardName = textOf(c, 'name');
    if (!cardName) continue;
    const k = cardName.toLowerCase();
    let img: string | undefined;
    for (const set of kids(c, 'set')) if ((img = picture(set))) break;
    // Printings are normally <set>s of one <card>, but a second <card> of that name is one too.
    if (cards.get(k)?.faces[0].img || (cards.has(k) && !img)) continue;
    cards.set(k, { key: `${id}:${k}`, name: cardName, layout: name, faces: [{ name: cardName, img, imgLarge: img }] });
  }
  if (!cards.size) throw new Error('the card list is empty');

  return {
    id,
    name,
    resolve: async lines => resolveByName(lines, l =>
      // A name that ends like a set code, "Imp (Red)", was split when it was typed.
      (l.set && !l.num ? cards.get(`${l.name} (${l.set})`.toLowerCase()) : undefined) ?? cards.get(l.name.toLowerCase())),
    decks: async () => [],
  };
}
