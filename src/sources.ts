import { resolveDeck, type DeckLine } from './cards';
import type { CardDef } from './table';

// Where a decklist's cards come from. Scryfall (Magic) is built in; any Card Game Simulator game
// file (cgs.json, https://github.com/finol-digital/FinolDigital.Cgs.Json) adds another game
// declaratively: where to fetch its card list, how to build image URLs, its back, card size and
// ready-made decks. Cards and images load from the game's own site, never rehosted. Cockatrice card
// lists (cards.xml) are a third kind, in cockatrice.ts.

export interface Resolved { defs: CardDef[]; deck: string[]; missing: string[] }

export interface CardSource {
  id: string;
  name: string;
  credit?: string;
  /** Cards for decklist lines ("4 Lightning Bolt"). */
  resolve(lines: DeckLine[], status: (s: string) => void): Promise<Resolved>;
  /** Ready-made decks the source offers, as decklist text. */
  decks(): Promise<{ name: string; text: string }[]>;
}

export const scryfall: CardSource = {
  id: 'scryfall',
  name: 'Magic (Scryfall)',
  credit: 'Card data and images: Scryfall; Magic is © Wizards of the Coast.',
  resolve: (lines, status) => resolveDeck(lines, status),
  decks: async () => [],
};

/** Resolve decklist lines against cards already in hand. */
export function resolveByName(lines: DeckLine[], find: (l: DeckLine) => CardDef | undefined): Resolved {
  const used = new Map<string, CardDef>(), deck: string[] = [], missing: string[] = [];
  for (const l of lines) {
    const d = find(l);
    if (!d) { missing.push(l.name); continue; }
    used.set(d.key, d);
    for (let i = 0; i < l.count; i++) deck.push(d.key);
  }
  return { defs: [...used.values()], deck, missing };
}

// ---- Card Game Simulator --------------------------------------------------------------

/** The cgs.json keys this importer reads (a subset; the rest are ignored). */
export interface CgsGame {
  name: string;
  copyright?: string;
  allCardsUrl?: string;
  allCardsUrlPageCount?: number;
  allCardsUrlPageCountIdentifier?: string;
  allCardsUrlPageCountDivisor?: number;
  allCardsUrlPageCountStartIndex?: number;
  allCardsUrlPageIdentifier?: string;
  allCardsUrlPostBodyContent?: string;
  allCardsUrlWrapped?: boolean;
  cardDataIdentifier?: string;
  cardIdIdentifier?: string;
  cardNameIdentifier?: string;
  cardSetIdentifier?: string;
  setCodeDefault?: string;
  cardImageFileType?: string;
  cardImageProperty?: string;
  cardImageUrl?: string;
  cardBackImageUrl?: string;
  /** Inches. */
  cardSize?: { x: number; y: number };
  deckUrls?: { name: string; url: string; txt?: string }[];
}

const MAX_PAGES = 60;
type Json = Record<string, unknown>;

/**
 * A value at a CGS property path: "a.b", "a[0].b", or CGS's own "a0.b" (a list's first item).
 * Missing anywhere: undefined.
 */
export function cgsPath(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const part of path.split('.')) {
    if (cur == null) return undefined;
    const m = /^(.*?)((?:\[\d+\])*)$/.exec(part)!;
    let key = m[1];
    const idx = [...m[2].matchAll(/\[(\d+)\]/g)].map(x => Number(x[1]));
    let next = (cur as Json)[key];
    if (next === undefined) {
      const t = /^(.*?)(\d+)$/.exec(key);
      if (t) { key = t[1]; next = (cur as Json)[key]; idx.unshift(Number(t[2])); }
    }
    cur = next;
    for (const i of idx) cur = Array.isArray(cur) ? cur[i] : undefined;
  }
  return cur;
}

/** Fill a CGS URL template: {cardId} {cardName} {cardSet} {cardImageFileType}, or {any.card.path}. */
function fillTemplate(t: string, card: Json, g: CgsGame, id: string, name: string, set: string) {
  return t.replace(/\{([^}]+)\}/g, (_, k: string) => {
    switch (k) {
      case 'cardId': return encodeURIComponent(id);
      case 'cardName': return encodeURIComponent(name);
      case 'cardSet': return encodeURIComponent(set);
      case 'cardImageFileType': return g.cardImageFileType ?? 'png';
      default: { const v = cgsPath(card, k); return v == null ? '' : String(v); }
    }
  });
}

async function fetchOk(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res;
}
export const fetchText = async (url: string) => (await fetchOk(url)).text();
const fetchJson = async (url: string, body?: string): Promise<unknown> =>
  (await fetchOk(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).json();

/** A CGS game as a card source. `src`: the cgs.json URL (or the parsed game, for tests). */
export async function cgsSource(src: string | CgsGame, base = location.href): Promise<CardSource & { game: CgsGame; cards: () => Promise<CardDef[]> }> {
  const gameUrl = typeof src === 'string' ? new URL(src, base).href : base;
  const g = typeof src === 'string' ? await fetchJson(gameUrl) as CgsGame : src;
  if (!g?.name) throw new Error('not a Card Game Simulator game (no "name")');
  const idKey = g.cardIdIdentifier ?? 'id', nameKey = g.cardNameIdentifier ?? 'name', setKey = g.cardSetIdentifier ?? 'set';
  const slug = g.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const size: [number, number] | undefined = g.cardSize ? [g.cardSize.x * 0.0254, g.cardSize.y * 0.0254] : undefined;
  const abs = (u: string) => new URL(u, gameUrl).href;

  let all: Promise<CardDef[]> | null = null;
  const loadAll = (status: (s: string) => void = () => {}) => all ??= (async () => {
    if (!g.allCardsUrl) throw new Error(`${g.name}: no allCardsUrl (cards listed only in sets aren't supported yet)`);
    const url = abs(g.allCardsUrl);
    const post = g.allCardsUrlPostBodyContent;
    const start = g.allCardsUrlPageCountStartIndex ?? 1;
    const page = async (p: number | null) => {
      const pid = g.allCardsUrlPageIdentifier ?? '';
      const body = post !== undefined ? `{${post}${p !== null && pid ? `${pid}${p}` : ''}}` : undefined;
      const u = post === undefined && p !== null && pid ? `${url}${pid}${p}` : url;
      return fetchJson(u, body);
    };
    status(`Fetching ${g.name} cards…`);
    const first = await page(g.allCardsUrlPageIdentifier ? start : null);
    let pages = g.allCardsUrlPageCount ?? 1;
    if (g.allCardsUrlPageCountIdentifier) {
      const n = Number(cgsPath(first, g.allCardsUrlPageCountIdentifier)) || 1;
      pages = g.allCardsUrlPageCountDivisor ? Math.ceil(n / g.allCardsUrlPageCountDivisor) : n;
    }
    const bodies = [first];
    for (let p = start + 1; p < start + Math.min(pages, MAX_PAGES); p++) {
      status(`Fetching ${g.name} cards: page ${p - start + 1} of ${Math.min(pages, MAX_PAGES)}…`);
      bodies.push(await page(p));
    }
    const rows = bodies.flatMap(b => {
      const list = g.cardDataIdentifier ? cgsPath(b, g.cardDataIdentifier) : b;
      return Array.isArray(list) ? list as Json[] : [];
    });
    const seen = new Set<string>();
    const defs: CardDef[] = [];
    for (const c of rows) {
      const id = String(cgsPath(c, idKey) ?? '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = String(cgsPath(c, nameKey) ?? id);
      const setV = cgsPath(c, setKey);
      const set = typeof setV === 'string' ? setV : g.setCodeDefault ?? '_CGSDEFAULT_';
      const prop = g.cardImageProperty && cgsPath(c, g.cardImageProperty);
      const img = typeof prop === 'string' && prop ? abs(prop) : g.cardImageUrl ? abs(fillTemplate(g.cardImageUrl, c, g, id, name, set)) : undefined;
      const def: CardDef = { key: `cgs:${slug}:${id}`, name, layout: slug, faces: [{ name, img, imgLarge: img }] };
      if (g.cardBackImageUrl) def.back = abs(g.cardBackImageUrl);
      if (size) def.size = size;
      defs.push(def);
    }
    if (!defs.length) throw new Error(`${g.name}: the card list was empty`);
    return defs;
  })().catch(e => { all = null; throw e; });

  return {
    id: `cgs:${slug}`,
    name: g.name,
    credit: g.copyright ? `${g.name} © ${g.copyright}, via Card Game Simulator.` : `${g.name}, via Card Game Simulator.`,
    game: g,
    cards: () => loadAll(),
    async resolve(lines, status) {
      const defs = await loadAll(status);
      const byName = new Map<string, CardDef>(), byId = new Map<string, CardDef>();
      for (const d of defs) { byId.set(d.key.slice(`cgs:${slug}:`.length).toLowerCase(), d); if (!byName.has(d.name.toLowerCase())) byName.set(d.name.toLowerCase(), d); }
      return resolveByName(lines, l => byName.get(l.name.toLowerCase()) ?? byId.get(l.name.toLowerCase()));
    },
    async decks() {
      const out: { name: string; text: string }[] = [];
      for (const d of g.deckUrls ?? []) {
        const u = d.url ?? d.txt;
        if (!u) continue;
        try {
          const res = await fetch(abs(u));
          if (res.ok) out.push({ name: d.name, text: await res.text() });
        } catch { /* skip an unreachable deck */ }
      }
      return out;
    },
  };
}

