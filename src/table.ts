import * as THREE from 'three';

// Table state and the intent-op applier. Ops are discrete intents ("draw the top of D"),
// never results; randomness lives in the applier. Continuous motion (held poses, grid bounds
// during a two-hand spread) is transient and written straight to decklet poses by the
// interaction layer, then committed with a `place` or `setLayout` op on release.

export interface FaceDef { name: string; img?: string; imgLarge?: string }
export interface CardDef { key: string; name: string; layout: string; faces: FaceDef[]; /** Back image URL (Scryfall); none = the Deckard back. */ back?: string }
export interface CardInst { id: string; def: string; face: number }
export type Layout = { kind: 'stack' } | { kind: 'grid'; w: number; h: number };

export interface Decklet {
  id: string;
  /** Card instance ids; [0] is on the +Z side (the top of a tabled stack). */
  cards: string[];
  /** +Z side shows card fronts. */
  faceUp: boolean;
  tapped: boolean;
  layout: Layout;
  /** Pose in table space. Local +Z is the face normal, +Y the card's top edge. */
  pos: [number, number, number];
  quat: [number, number, number, number];
  tabled: boolean;
  /** Bumped on structural change so views know to rebuild. */
  rev: number;
}

export interface TableState {
  v: 1;
  seq: number;
  seed: number;
  defs: Record<string, CardDef>;
  cards: Record<string, CardInst>;
  decklets: Record<string, Decklet>;
}

export type Where = 'top' | 'bottom' | number;
export type Vec3 = [number, number, number];
export type Quat4 = [number, number, number, number];

export type Op =
  | { t: 'spawn'; defs: CardDef[]; deck: string[]; faceUp: boolean; pos: Vec3; quat: Quat4; tabled: boolean; shuffle?: boolean }
  | { t: 'draw'; from: string; at: Where }
  | { t: 'place'; d: string; pos: Vec3; quat: Quat4; tabled: boolean }
  | { t: 'merge'; src: string; dst: string; at: Where }
  | { t: 'tap'; d: string }
  | { t: 'flipFace'; d: string }
  | { t: 'turnOver'; d: string }
  | { t: 'shuffle'; d: string }
  | { t: 'setLayout'; d: string; layout: Layout }
  | { t: 'clear' };

export type Result = { ok: true; created?: string; card?: string } | { ok: false; why: string };

export function emptyTable(seed = (Math.random() * 2 ** 32) >>> 0): TableState {
  return { v: 1, seq: 1, seed, defs: {}, cards: {}, decklets: {} };
}

function rand(s: TableState) {
  // mulberry32
  s.seed = (s.seed + 0x6d2b79f5) >>> 0;
  let t = s.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffleInPlace<T>(s: TableState, a: T[]) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand(s) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}

const nextId = (s: TableState, p: string) => `${p}${s.seq++}`;
const FLIP_Y = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

function index(d: Decklet, at: Where, forInsert: boolean) {
  if (at === 'top') return 0;
  if (at === 'bottom') return forInsert ? d.cards.length : d.cards.length - 1;
  return Math.max(0, Math.min(at, forInsert ? d.cards.length : d.cards.length - 1));
}

export function apply(s: TableState, op: Op): Result {
  const get = (id: string) => s.decklets[id];
  switch (op.t) {
    case 'spawn': {
      for (const def of op.defs) s.defs[def.key] = def;
      const ids = op.deck.filter(k => s.defs[k]).map(def => {
        const id = nextId(s, 'c');
        s.cards[id] = { id, def, face: 0 };
        return id;
      });
      if (!ids.length) return { ok: false, why: 'empty deck' };
      if (op.shuffle) shuffleInPlace(s, ids);
      const id = nextId(s, 'd');
      s.decklets[id] = { id, cards: ids, faceUp: op.faceUp, tapped: false, layout: { kind: 'stack' }, pos: op.pos, quat: op.quat, tabled: op.tabled, rev: 0 };
      return { ok: true, created: id };
    }
    case 'draw': {
      const src = get(op.from);
      if (!src || !src.cards.length) return { ok: false, why: 'no source' };
      const [card] = src.cards.splice(index(src, op.at, false), 1);
      const id = nextId(s, 'd');
      // A drawn card keeps the source's facing: from a face-down deck it comes off face-down.
      s.decklets[id] = { id, cards: [card], faceUp: src.faceUp, tapped: false, layout: { kind: 'stack' }, pos: [...src.pos], quat: [...src.quat], tabled: false, rev: 0 };
      if (!src.cards.length) delete s.decklets[src.id];
      else {
        src.rev++;
        if (src.cards.length === 1) src.layout = { kind: 'stack' };
      }
      return { ok: true, created: id, card };
    }
    case 'place': {
      const d = get(op.d);
      if (!d) return { ok: false, why: 'no decklet' };
      d.pos = [...op.pos];
      d.quat = [...op.quat];
      d.tabled = op.tabled;
      return { ok: true };
    }
    case 'merge': {
      const src = get(op.src);
      const dst = get(op.dst);
      if (!src || !dst || src === dst) return { ok: false, why: 'bad merge' };
      const moving = src.faceUp === dst.faceUp ? src.cards : [...src.cards].reverse();
      dst.cards.splice(index(dst, op.at, true), 0, ...moving);
      delete s.decklets[src.id];
      dst.rev++;
      return { ok: true };
    }
    case 'tap': {
      const d = get(op.d);
      if (!d) return { ok: false, why: 'no decklet' };
      d.tapped = !d.tapped;
      return { ok: true };
    }
    case 'flipFace': {
      const d = get(op.d);
      if (!d || d.cards.length !== 1) return { ok: false, why: 'not a single' };
      const c = s.cards[d.cards[0]];
      const faces = s.defs[c.def]?.faces.length ?? 1;
      if (faces < 2) return { ok: false, why: 'single-faced' };
      c.face = (c.face + 1) % faces;
      d.rev++;
      return { ok: true };
    }
    case 'turnOver': {
      const d = get(op.d);
      if (!d) return { ok: false, why: 'no decklet' };
      d.cards.reverse();
      d.faceUp = !d.faceUp;
      const q = new THREE.Quaternion(...d.quat).multiply(FLIP_Y);
      d.quat = [q.x, q.y, q.z, q.w];
      d.rev++;
      return { ok: true };
    }
    case 'shuffle': {
      const d = get(op.d);
      if (!d) return { ok: false, why: 'no decklet' };
      shuffleInPlace(s, d.cards);
      d.rev++;
      return { ok: true };
    }
    case 'setLayout': {
      const d = get(op.d);
      if (!d) return { ok: false, why: 'no decklet' };
      d.layout = op.layout.kind === 'grid' ? { ...op.layout } : { kind: 'stack' };
      d.rev++;
      return { ok: true };
    }
    case 'clear':
      s.cards = {};
      s.decklets = {};
      return { ok: true };
  }
}

/** The card whose front is visible on a decklet face, if any. */
export function visibleCard(s: TableState, d: Decklet, face: 'top' | 'bottom', cell: number): string | null {
  if (d.layout.kind === 'grid' && cell >= 0) return d.faceUp ? d.cards[cell] ?? null : null;
  if (face === 'top') return d.faceUp ? d.cards[0] : null;
  return d.faceUp ? null : d.cards[d.cards.length - 1];
}
