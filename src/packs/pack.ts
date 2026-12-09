import { unzipSync } from 'fflate';
import type { CardDef, PieceDef } from '../table';
import { flipsFor, measure, restsFromAxes } from '../pieces';

// Deckard packs: a pack.json (format "deckard-pack/1") plus its art and meshes, either hosted
// (a URL to the pack.json; paths resolve against it, so peers can fetch the same files) or as a
// .zip (assets become blob: URLs, so only this browser sees the art). See docs/packs.md.

export interface PackJson {
  format: 'deckard-pack/1';
  id: string;
  name: string;
  license?: string;
  credit?: string;
  /** Default card size in millimetres (63×88 if absent) and back image. */
  cardSize?: [number, number];
  back?: string;
  cards?: {
    id: string; name: string;
    img?: string; faces?: { name: string; img?: string }[];
    back?: string; size?: [number, number];
  }[];
  /** Decks to put on the table; with none, one deck of every card. `cards`: ids (repeat for copies) or { id: count }. */
  decks?: { name?: string; cards: string[] | Record<string, number>; faceUp?: boolean; shuffle?: boolean }[];
  pieces?: {
    id: string; name: string;
    mesh?: string; shape?: 'disc' | 'cube' | 'pawn'; color?: string;
    /** Shape size in millimetres: [width, height, depth], +Y up. */
    size?: [number, number, number];
    /** Mesh scale (glTF is metres). */
    scale?: number;
    /** Model axes that can point up when it rests: "+y" (as authored), "-y", "+x", ... Default ["+y"]. */
    rests?: string[];
    /** How many to put out (in groups of up to 8). Default 1. */
    count?: number;
  }[];
}

export interface Pack {
  id: string; name: string; credit?: string; license?: string;
  defs: CardDef[];
  decks: { name: string; keys: string[]; faceUp: boolean; shuffle: boolean }[];
  pieces: { def: PieceDef; count: number }[];
  /** Assets are this browser's blob: URLs (from a zip), which other players can't load. */
  local: boolean;
}

const MM = 0.001;

/** Turn a parsed pack.json into card and piece defs; `url` resolves a path in the pack. */
export async function buildPack(j: PackJson, url: (path: string) => string, local: boolean): Promise<Pack> {
  if (j.format !== 'deckard-pack/1') throw new Error(`not a Deckard pack (format "${j.format ?? ''}", expected "deckard-pack/1")`);
  if (!j.id || !/^[a-z0-9][a-z0-9._-]*$/i.test(j.id)) throw new Error('pack id: letters, digits, . _ - only');
  const at = (p?: string) => (p ? url(p) : undefined);
  const mm = (s?: [number, number]): [number, number] | undefined => (s ? [s[0] * MM, s[1] * MM] : undefined);
  const defs: CardDef[] = (j.cards ?? []).map(c => {
    const faces = c.faces?.length ? c.faces.map(f => ({ name: f.name, img: at(f.img), imgLarge: at(f.img) })) : [{ name: c.name, img: at(c.img), imgLarge: at(c.img) }];
    const def: CardDef = { key: `${j.id}:${c.id}`, name: c.name, layout: j.id, faces };
    const back = at(c.back ?? j.back);
    if (back) def.back = back;
    const size = mm(c.size ?? j.cardSize);
    if (size) def.size = size;
    return def;
  });
  const known = new Set(defs.map(d => d.key));
  const keyOf = (id: string) => {
    const k = `${j.id}:${id}`;
    if (!known.has(k)) throw new Error(`deck lists unknown card "${id}"`);
    return k;
  };
  const decks = (j.decks?.length ? j.decks : defs.length ? [{ cards: (j.cards ?? []).map(c => c.id) }] : []).map((d, i) => ({
    name: d.name ?? (j.decks && j.decks.length > 1 ? `${j.name} ${i + 1}` : j.name),
    keys: Array.isArray(d.cards) ? d.cards.map(keyOf) : Object.entries(d.cards).flatMap(([id, n]) => Array(Math.max(0, n | 0)).fill(keyOf(id))),
    faceUp: !!d.faceUp,
    shuffle: d.shuffle ?? true,
  }));
  const pieces: Pack['pieces'] = [];
  for (const p of j.pieces ?? []) {
    if (!p.mesh && !p.shape) throw new Error(`piece "${p.id}": needs a mesh or a shape`);
    const rests = restsFromAxes(p.rests?.length ? p.rests : ['+y']);
    const base = {
      key: `${j.id}:${p.id}`, name: p.name, rests, flip: flipsFor(rests),
      ...(p.mesh ? { mesh: url(p.mesh) } : {}), ...(p.shape ? { shape: p.shape } : {}),
      ...(p.color ? { color: p.color } : {}), ...(p.scale ? { scale: p.scale } : {}),
      ...(p.size ? { dims: [p.size[0] * MM, p.size[1] * MM, p.size[2] * MM] as [number, number, number] } : {}),
    };
    const { foot, h } = await measure(base);
    pieces.push({ def: { ...base, foot, h }, count: Math.max(1, p.count ?? 1) });
  }
  return { id: j.id, name: j.name, credit: j.credit, license: j.license, defs, decks, pieces, local };
}

/** A hosted pack: the URL of its pack.json. */
export async function loadPackUrl(src: string): Promise<Pack> {
  const abs = new URL(src, location.href).href;
  const res = await fetch(abs);
  if (!res.ok) throw new Error(`${res.status} fetching ${src}`);
  const j = await res.json() as PackJson;
  return buildPack(j, p => new URL(p, abs).href, false);
}

const MIME: Record<string, string> = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json',
};

/** A zipped pack: pack.json at the top, or inside one top folder. */
export async function loadPackZip(data: ArrayBuffer): Promise<Pack> {
  const files = unzipSync(new Uint8Array(data));
  const jsonPath = Object.keys(files).filter(p => p.endsWith('pack.json')).sort((a, b) => a.length - b.length)[0];
  if (!jsonPath) throw new Error('no pack.json in the zip');
  const root = jsonPath.slice(0, -'pack.json'.length);
  const j = JSON.parse(new TextDecoder().decode(files[jsonPath])) as PackJson;
  const urls = new Map<string, string>();
  const url = (p: string) => {
    if (/^[a-z]+:/i.test(p)) return p; // already absolute (a CDN)
    const path = root + p.replace(/^\.\//, '');
    let u = urls.get(path);
    if (!u) {
      const bytes = files[path];
      if (!bytes) throw new Error(`pack file missing from zip: ${p}`);
      const ext = path.split('.').pop()!.toLowerCase();
      u = URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME[ext] ?? 'application/octet-stream' }));
      urls.set(path, u);
    }
    return u;
  };
  return buildPack(j, url, true);
}
