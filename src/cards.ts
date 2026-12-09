import * as THREE from 'three';
import type { CardDef } from './table';
import { TUNE } from './tune';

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
  card_back_id?: string;
}

/** Scryfall's standard Magic card back; every non-special card uses it. */
export const MTG_BACK_ID = '0aeebaf5-8c7d-4636-9e82-8c27447861f7';
const backUrl = (id: string) => `https://backs.scryfall.io/large/${id[0]}/${id[1]}/${id}.jpg`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function defFromScryfall(c: ScryCard): CardDef {
  const faces = c.card_faces?.every(f => f.image_uris)
    ? c.card_faces.map(f => ({ name: f.name, img: f.image_uris!.large, imgLarge: f.image_uris!.png }))
    : [{ name: c.name, img: c.image_uris?.large, imgLarge: c.image_uris?.png }];
  return { key: c.id, name: c.name, layout: c.layout, faces, back: backUrl(c.card_back_id ?? MTG_BACK_ID) };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Resolved cards are kept per browser for a month, so reloading a deck makes no API calls.
const SCRY_KEY = 'deckard-web:scryfall:v1';
const SCRY_TTL = 30 * 24 * 3600 * 1000;
type ScryCache = Record<string, { t: number; c: ScryCard }>;
function readScryCache(): ScryCache {
  try { return JSON.parse(localStorage.getItem(SCRY_KEY) ?? '{}') as ScryCache; } catch { return {}; }
}
function trim(c: ScryCard): ScryCard {
  const uris = (u?: Record<string, string>) => (u ? { large: u.large, png: u.png } : undefined);
  return {
    id: c.id, name: c.name, layout: c.layout, set: c.set, collector_number: c.collector_number, image_uris: uris(c.image_uris),
    card_faces: c.card_faces?.map(f => ({ name: f.name, image_uris: uris(f.image_uris) })),
    card_back_id: c.card_back_id,
  };
}

/** Resolve a decklist through /cards/collection (75 ids a request, 2 requests a second). */
export async function resolveDeck(lines: DeckLine[], status: (s: string) => void = () => {}) {
  const unique = new Map<string, DeckLine>();
  for (const l of lines) unique.set(l.set && l.num ? `${l.set}/${l.num}` : l.name.toLowerCase(), l);
  const cache = readScryCache();
  const now = Date.now();
  const found = new Map<string, ScryCard>();
  for (const [key] of unique) {
    const hit = cache[key];
    if (hit && now - hit.t < SCRY_TTL && (hit.c.image_uris?.png || hit.c.card_faces?.[0]?.image_uris?.png)) found.set(key, hit.c);
  }
  const entries = [...unique.entries()].filter(([k]) => !found.has(k));
  const missing: string[] = [];
  if (!entries.length) status(`All ${unique.size} cards known from earlier loads.`);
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
      if (c) { found.set(key, c); cache[key] = { t: now, c: trim(c) }; } else missing.push(l.name);
    }
  }
  if (entries.length) {
    for (const k of Object.keys(cache)) if (now - cache[k].t > SCRY_TTL) delete cache[k];
    try { localStorage.setItem(SCRY_KEY, JSON.stringify(cache)); } catch { /* full: skip caching */ }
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

// Placeholders are drawn at the size of the image that will replace them (Scryfall large and png),
// so the texture keeps its size when the download lands.
const SIZES = { N: [672, 936], L: [745, 1040] } as const;
/** Texture size for a card: the standard height, the card's own width (packs may be narrower). */
const texSize = (def: CardDef | undefined, s: 'N' | 'L'): [number, number] => {
  const [w, h] = SIZES[s];
  return def?.size ? [Math.round(h * def.size[0] / def.size[1]), h] : [w, h];
};

function faceCanvas(name: string, sub: string, [w, h]: readonly [number, number]) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  g.scale(w / 488, h / 680);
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

const IMAGE_CACHE = 'deckard-card-images-v1';

/** An SVG blob as a drawable image (createImageBitmap can't decode SVG); it rasterizes at draw size. */
async function svgImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // decode() has the pixels' source; the element keeps working after the URL goes.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Fetch an image through the Cache API (when the page is a secure context) and decode it. */
async function fetchImage(url: string): Promise<{ img: ImageBitmap | HTMLImageElement; cached: boolean }> {
  // Only http(s) responses can be cached (a zipped pack's art is blob: URLs).
  const store = 'caches' in self && /^https?:/.test(url) ? await caches.open(IMAGE_CACHE).catch(() => null) : null;
  let res = await store?.match(url);
  const cached = !!res;
  if (!res) {
    res = await fetch(url, { mode: 'cors' });
    if (!res.ok) throw new Error(`${res.status}`);
    if (store) await store.put(url, res.clone()).catch(() => {});
  }
  const blob = await res.blob();
  if (blob.type.includes('svg') || url.endsWith('.svg')) return { img: await svgImage(blob), cached };
  return { img: await createImageBitmap(blob), cached };
}

/** Mip LOD bias for card faces (negative = sharper); shared by every card material. */
export const cardBias = { value: TUNE.texBias };
/** 1: supersample card faces with 4 taps per pixel; 0: one biased tap. */
export const cardSS = { value: 1 };

// Ben Golus's "sharper mipmapping": four taps on a rotated grid inside the pixel's footprint
// (from the UV derivatives), each one mip sharper, averaged. Sharper than one trilinear tap
// without as much shimmer as a plain negative bias. The taps cover the pixel between them, so
// they sample one level sharper than the Sharpness setting (cardBias) asks of a single tap.
// Measured on desktop (tests/sharpness.spec.ts, held card at ~9:1 minification): 1 tap at -1
// scores edge 16.9 / shimmer 3.3; 4 taps at -2 score 14.0 / 2.9; no bias 11.2 / 2.6.
const CARD_SAMPLE = `
uniform float cardBias;
uniform float cardSS;
vec4 cardSample( sampler2D tex, vec2 uv ) {
  if ( cardSS < 0.5 ) return texture( tex, uv, cardBias );
  vec2 dx = dFdx( uv ), dy = dFdy( uv );
  vec2 o = vec2( 0.125, 0.375 );
  float b = cardBias - 1.0;
  vec4 c = texture( tex, uv + o.x * dx + o.y * dy, b );
  c += texture( tex, uv - o.x * dx - o.y * dy, b );
  c += texture( tex, uv + o.y * dx - o.x * dy, b );
  c += texture( tex, uv - o.y * dx + o.x * dy, b );
  return c * 0.25;
}
`;

export class Textures {
  readonly back: THREE.Texture;
  private cache = new Map<string, THREE.Texture>();
  private mats = new Map<THREE.Texture, THREE.MeshStandardMaterial>();
  /** Set false in tests to keep everything offline. */
  network = true;
  /** Image loads: started, finished, of which from the browser cache, failed. */
  readonly loads = { started: 0, done: 0, cached: 0, failed: 0 };
  onLoadsSettled: () => void = () => {};

  constructor(private renderer: THREE.WebGLRenderer) {
    this.back = this.prep(new THREE.CanvasTexture(backCanvas()));
  }

  get maxAnisotropy() { return this.renderer.capabilities.getMaxAnisotropy(); }

  private prep(t: THREE.Texture) {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return t;
  }

  face(def: CardDef | undefined, face: number, large = false): THREE.Texture {
    if (!def) return this.back;
    const f = def.faces[Math.min(face, def.faces.length - 1)];
    const url = large ? f.imgLarge ?? f.img : f.img;
    const size = large ? 'L' : 'N';
    const key = `${def.key}|${face}|${url ? size : 'P'}`;
    let t = this.cache.get(key);
    if (t) return t;
    const canvas = faceCanvas(f.name, def.faces.length > 1 ? `${def.layout} · face ${face + 1}/${def.faces.length}` : def.layout, texSize(def, size));
    t = this.prep(new THREE.CanvasTexture(canvas));
    this.cache.set(key, t);
    if (url && this.network) this.loadInto(canvas, t, url);
    return t;
  }

  /**
   * The back for a card: its Scryfall back (the standard Magic back for cards resolved from
   * Scryfall, including tables saved before backs were recorded), else the Deckard back.
   */
  backFor(def: CardDef | undefined): THREE.Texture {
    const url = def?.back ?? (def && UUID.test(def.key) ? backUrl(MTG_BACK_ID) : undefined);
    if (!url || !this.network) return this.back;
    const key = `back|${url}`;
    let t = this.cache.get(key);
    if (t) return t;
    const [w, h] = texSize(def, 'N');
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d')!.drawImage(backCanvas(), 0, 0, w, h);
    t = this.prep(new THREE.CanvasTexture(canvas));
    this.cache.set(key, t);
    this.loadInto(canvas, t, url);
    return t;
  }

  /** Fetch an image (through the Cache API) and draw it over a placeholder texture's canvas. */
  private loadInto(canvas: HTMLCanvasElement, tex: THREE.Texture, url: string) {
    this.loads.started++;
    fetchImage(url)
      .then(({ img, cached }) => {
        // Same texture size and orientation, just new pixels.
        const g = canvas.getContext('2d')!;
        g.setTransform(1, 0, 0, 1, 0, 0); // the placeholder drawing may have left a scale on this context
        // Art of another shape (hanafuda are narrower than Magic cards) is centred on black
        // rather than stretched; within 3% it just fills.
        const iw = img.width || canvas.width, ih = img.height || canvas.height;
        const cw = canvas.width, ch = canvas.height;
        if (Math.abs(iw / ih - cw / ch) / (cw / ch) < 0.03) g.drawImage(img, 0, 0, cw, ch);
        else {
          const k = Math.min(cw / iw, ch / ih), w = iw * k, h = ih * k;
          g.fillStyle = '#121212'; g.fillRect(0, 0, cw, ch);
          g.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
        }
        if ('close' in img) img.close();
        tex.needsUpdate = true;
        if (cached) this.loads.cached++;
      })
      .catch(e => { this.loads.failed++; console.warn('card image', url, e); })
      .finally(() => { this.loads.done++; if (this.loads.done === this.loads.started) this.onLoadsSettled(); });
  }

  /** Start fetching every face of these cards, so drawn cards show their art at once. */
  preload(defs: CardDef[]) {
    for (const d of defs) { d.faces.forEach((_, i) => this.face(d, i)); this.backFor(d); }
  }

  /** Unlit and not tone-mapped, for the preview: the card's own colours at full brightness. */
  flat(t: THREE.Texture) {
    return new THREE.MeshBasicMaterial({ map: t, depthTest: false, transparent: true, toneMapped: false });
  }

  material(t: THREE.Texture) {
    let m = this.mats.get(t);
    if (!m) {
      // Glossy card stock: lit, with soft reflections from the scene environment.
      m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.38, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      // Sample one notch sharper than the GPU's mip choice: card text stays readable at arm's
      // length, where trilinear filtering would already blur it.
      // The bias is one shared uniform, so the Sharpness setting changes every card live.
      m.onBeforeCompile = sh => {
        sh.uniforms.cardBias = cardBias;
        sh.uniforms.cardSS = cardSS;
        sh.fragmentShader = CARD_SAMPLE + sh.fragmentShader.replace('#include <map_fragment>',
          THREE.ShaderChunk.map_fragment.replace('texture2D( map, vMapUv )', 'cardSample( map, vMapUv )'));
      };
      m.customProgramCacheKey = () => 'card-ss-uniform';
      this.mats.set(t, m);
    }
    return m;
  }
}
