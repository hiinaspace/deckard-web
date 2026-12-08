import * as THREE from 'three';
import type { CardDef } from './table';

// Card data: decklist parsing, Scryfall resolution (MTG only; Scryfall's terms keep its data
// to Magic), an offline fixture deck, and textures with placeholders until images arrive.

export interface DeckLine { count: number; name: string; set?: string; num?: string }

const SECTION = /^(deck|main ?deck|sideboard|commander|companion|maybeboard)\s*:?$/i;

export function parseDeck(text: string): DeckLine[] {
  const out: DeckLine[] = [];
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.replace(/\s+\*[A-Z]+\*\s*$/, '').trim(); // foil / etched markers
    if (!raw || raw.startsWith('#') || raw.startsWith('//') || SECTION.test(raw)) continue;
    const m = raw.match(/^(?:SB:\s*)?(\d+)\s*x?\s+(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([\w★-]+))?)?\s*$/);
    if (m) out.push({ count: Number(m[1]), name: m[2], set: m[3]?.toLowerCase(), num: m[4] });
    else out.push({ count: 1, name: raw });
  }
  return out;
}

interface ScryCard {
  id: string; name: string; layout: string; set: string; collector_number: string;
  image_uris?: Record<string, string>;
  card_faces?: { name: string; image_uris?: Record<string, string> }[];
}

export function defFromScryfall(c: ScryCard): CardDef {
  const faces = c.card_faces?.every(f => f.image_uris)
    ? c.card_faces.map(f => ({ name: f.name, img: f.image_uris!.normal, imgLarge: f.image_uris!.large }))
    : [{ name: c.name, img: c.image_uris?.normal, imgLarge: c.image_uris?.large }];
  return { key: c.id, name: c.name, layout: c.layout, faces };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Resolve a decklist through /cards/collection (75 ids a request, 2 requests a second). */
export async function resolveDeck(lines: DeckLine[], status: (s: string) => void = () => {}) {
  const unique = new Map<string, DeckLine>();
  for (const l of lines) unique.set(l.set && l.num ? `${l.set}/${l.num}` : l.name.toLowerCase(), l);
  const entries = [...unique.entries()];
  const found = new Map<string, ScryCard>();
  const missing: string[] = [];
  for (let i = 0; i < entries.length; i += 75) {
    if (i) await sleep(550);
    status(`Looking up cards ${i + 1}–${Math.min(i + 75, entries.length)} of ${entries.length} on Scryfall…`);
    const chunk = entries.slice(i, i + 75);
    const identifiers = chunk.map(([, l]) => (l.set && l.num ? { set: l.set, collector_number: l.num } : { name: l.name }));
    const res = await fetch('https://api.scryfall.com/cards/collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ identifiers }),
    });
    if (!res.ok) throw new Error(`Scryfall ${res.status}`);
    const body = (await res.json()) as { data: ScryCard[] };
    for (const [key, l] of chunk) {
      const c = body.data.find(c =>
        l.set && l.num
          ? c.set === l.set && c.collector_number === l.num
          : c.name.toLowerCase() === l.name.toLowerCase() || c.card_faces?.[0]?.name.toLowerCase() === l.name.toLowerCase());
      if (c) found.set(key, c);
      else missing.push(l.name);
    }
  }
  const defs = new Map<string, CardDef>();
  const deck: string[] = [];
  for (const l of lines) {
    const c = found.get(l.set && l.num ? `${l.set}/${l.num}` : l.name.toLowerCase());
    if (!c) continue;
    if (!defs.has(c.id)) defs.set(c.id, defFromScryfall(c));
    for (let i = 0; i < l.count; i++) deck.push(c.id);
  }
  return { defs: [...defs.values()], deck, missing };
}

export const SAMPLE_DECK = `20 Mountain
4 Lightning Bolt
4 Monastery Swiftspear
4 Goblin Guide
4 Delver of Secrets
4 Fable of the Mirror-Breaker
4 Brazen Borrower
4 Kessig Prowler`;

/** Offline cards with drawn faces: a 32-card library and an 8-card face-up pile. */
export function fixtureDecks(): { defs: CardDef[]; library: string[]; pile: string[] } {
  const names = ['Ember Wisp', 'Tidal Scholar', 'Grove Sentinel', 'Ash Herald', 'Lantern Moth', 'Quarry Golem', 'Saltmarsh Witch', 'Copper Familiar'];
  const defs: CardDef[] = names.map((name, i) => ({ key: `fx${i}`, name, layout: 'normal', faces: [{ name }] }));
  defs.push({ key: 'fxdfc', name: 'Moonlit Ward // Howling Warden', layout: 'transform', faces: [{ name: 'Moonlit Ward' }, { name: 'Howling Warden' }] });
  const library: string[] = [];
  for (let i = 0; i < 32; i++) library.push(defs[i % defs.length].key);
  return { defs, library, pile: ['fxdfc', ...names.slice(0, 7).map((_, i) => `fx${i}`)] };
}

// ---- textures ----------------------------------------------------------------------------

function hashHue(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, lh: number) {
  let line = '';
  for (const word of text.split(' ')) {
    const t = line ? `${line} ${word}` : word;
    if (ctx.measureText(t).width > maxW && line) { ctx.fillText(line, x, y); y += lh; line = word; }
    else line = t;
  }
  ctx.fillText(line, x, y);
}

function faceCanvas(name: string, sub: string) {
  const c = document.createElement('canvas');
  c.width = 488; c.height = 680;
  const g = c.getContext('2d')!;
  const hue = hashHue(name);
  g.fillStyle = '#111'; g.fillRect(0, 0, 488, 680);
  g.fillStyle = `hsl(${hue} 35% 72%)`; g.fillRect(18, 18, 452, 644);
  g.fillStyle = `hsl(${hue} 45% 40%)`; g.fillRect(40, 96, 408, 300);
  g.fillStyle = '#111'; g.font = 'bold 38px sans-serif';
  wrap(g, name, 36, 66, 416, 40);
  g.font = '28px sans-serif';
  wrap(g, sub, 40, 450, 408, 34);
  return c;
}

function backCanvas() {
  const c = document.createElement('canvas');
  c.width = 488; c.height = 680;
  const g = c.getContext('2d')!;
  g.fillStyle = '#1b1530'; g.fillRect(0, 0, 488, 680);
  g.strokeStyle = '#c8a24a'; g.lineWidth = 10; g.strokeRect(30, 30, 428, 620);
  g.lineWidth = 3; g.strokeRect(52, 52, 384, 576);
  g.fillStyle = '#c8a24a'; g.font = 'bold 54px serif'; g.textAlign = 'center';
  g.fillText('DECKARD', 244, 355);
  return c;
}

export class Textures {
  readonly back: THREE.Texture;
  private cache = new Map<string, THREE.Texture>();
  private mats = new Map<THREE.Texture, THREE.MeshStandardMaterial>();
  private loader = new THREE.ImageLoader().setCrossOrigin('anonymous');
  /** Set false in tests to keep everything offline. */
  network = true;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.back = this.prep(new THREE.CanvasTexture(backCanvas()));
  }

  private prep(t: THREE.Texture) {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return t;
  }

  face(def: CardDef | undefined, face: number, large = false): THREE.Texture {
    if (!def) return this.back;
    const f = def.faces[Math.min(face, def.faces.length - 1)];
    const url = large ? f.imgLarge ?? f.img : f.img;
    const key = `${def.key}|${face}|${url ? (large ? 'L' : 'N') : 'P'}`;
    let t = this.cache.get(key);
    if (t) return t;
    t = this.prep(new THREE.CanvasTexture(faceCanvas(f.name, def.faces.length > 1 ? `${def.layout} · face ${face + 1}/${def.faces.length}` : def.layout)));
    this.cache.set(key, t);
    if (url && this.network) {
      const tex = t;
      this.loader.load(url, img => { tex.image = img; tex.needsUpdate = true; }, undefined, e => console.warn('card image', url, e));
    }
    return t;
  }

  material(t: THREE.Texture) {
    let m = this.mats.get(t);
    if (!m) {
      // Glossy card stock: lit, with soft reflections from the scene environment.
      m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.38, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      this.mats.set(t, m);
    }
    return m;
  }
}
