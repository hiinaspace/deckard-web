import * as THREE from 'three';

// Table state and the intent-op applier. Ops are discrete intents ("draw the top of D"),
// never results; randomness lives in the applier. Continuous motion (held poses, grid bounds
// during a two-hand spread) is transient and written straight to decklet poses by the
// interaction layer, then committed with a `place` or `setLayout` op on release.

export interface FaceDef { name: string; img?: string; imgLarge?: string }
export interface CardDef {
  key: string; name: string; layout: string; faces: FaceDef[];
  /** Back image URL (Scryfall, or a pack's); none = the Deckard back. */ back?: string;
  /** Card size in metres at scale 1 (a pack's); none = 63×88 mm. */ size?: [number, number];
}
/** `owner`: the seat whose deck the card came from (absent = seat 0). Cards of different owners never merge. */
export interface CardInst { id: string; def: string; face: number; owner?: number }
export type Layout = { kind: 'stack' } | { kind: 'grid'; w: number; h: number };

/** Non-card table items (Udon's bags, counters, dice and notecards). Cards have no kind. */
export type ItemKind = 'bag' | 'counter' | 'dice' | 'note';
/**
 * A board-game piece type from a pack: a mesh (or a simple shape) with the orientations it can
 * rest in. Pieces group, split and turn over like dice, but aren't thrown.
 */
export interface PieceDef {
  key: string; name: string;
  /** glTF/GLB URL (+Y up, metres); none = `shape`. */ mesh?: string;
  shape?: 'disc' | 'cube' | 'pawn';
  color?: string;
  /** Size (m) for a shape: [width, height, depth] in its own +Y-up frame; meshes are scaled by `scale`. */
  dims?: [number, number, number];
  scale?: number;
  /** Rest orientations: rotations (x, y, z, w) taking the +Y-up model into the item's +Z-up frame. */
  rests: Quat4[];
  /** For each rest, the one it lands in when the group is turned over. */
  flip: number[];
  /** Widest footprint and tallest height over its rests (m), for grouping and hit tests. */
  foot: number; h: number;
}
/** One d6 (or pack piece): `v` is the face toward the decklet's +Z (1-6; a piece's rest index), `yaw` its turn about that axis. */
export interface Die { id: string; v: number; yaw: number; /** Where it came to rest after a throw (decklet-local x, y); none = its grid slot. */ at?: [number, number] }
/** A drawable card: w×h metres; strokes as flat [u0, v0, u1, v1, ...], 0..10000 across the card. */
export interface Note { w: number; h: number; strokes: number[][] }
export const DICE_MAX = 8;
export const NOTE_MIN = 0.03, NOTE_MAX = 1;
export const NOTE_MAX_STROKES = 256;

export interface Decklet {
  id: string;
  kind?: ItemKind;
  /** bag: what it hands out. */
  bag?: 'counter' | 'dice' | 'note';
  counter?: number;
  dice?: Die[];
  /** A group of pack pieces rather than d6s: the piece type and its size (for layout without the def). */
  piece?: { key: string; foot: number; h: number };
  note?: Note;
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
  /** Card size (m, at scale 1) when not 63×88 mm; set from the deck's defs, kept by draws. */
  size?: [number, number];
  /** Bumped on structural change so views know to rebuild. */
  rev: number;
}

export interface TableState {
  v: 1;
  seq: number;
  /** Id counters for seats other than 0 (multiplayer), so concurrent creators never collide. */
  seqs?: Record<string, number>;
  seed: number;
  defs: Record<string, CardDef>;
  /** Piece types from packs, by key. */
  pieces?: Record<string, PieceDef>;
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
  | { t: 'flipFace'; d: string; /** A card inside d (e.g. from the preview); default: d's only card. */ card?: string }
  | { t: 'turnOver'; d: string }
  | { t: 'shuffle'; d: string }
  | { t: 'setLayout'; d: string; layout: Layout }
  | { t: 'clear' }
  /** A new item (or bag). Dice get one die with a random face. */
  | { t: 'spawnItem'; kind: ItemKind; bag?: 'counter' | 'dice' | 'note'; pos: Vec3; quat: Quat4; tabled: boolean; counter?: number; w?: number; h?: number }
  /** `n` pieces of a pack's type in one group, each in rest 0 (or `rest`). */
  | { t: 'spawnPieces'; def: PieceDef; n: number; pos: Vec3; quat: Quat4; tabled: boolean; rest?: number }
  | { t: 'remove'; d: string }
  | { t: 'setCounter'; d: string; value: number }
  /** Move one die into `to`, or into a new dice decklet at pos/quat (created). */
  | { t: 'moveDie'; from: string; die: string; to?: string; pos?: Vec3; quat?: Quat4 }
  /**
   * Throw: the decklet lands at pos/quat. With `dice` (from the thrower's physics), each die gets
   * that face, turn and resting spot; without, random faces in the grid. `path` is the recorded
   * flight for views to replay; the applier ignores it.
   */
  | { t: 'roll'; d: string; pos: Vec3; quat: Quat4; dice?: { v: number; yaw: number; at: [number, number] }[]; path?: number[] }
  | { t: 'stroke'; d: string; pts: number[] }
  | { t: 'resizeNote'; d: string; w: number; h: number; pos: Vec3 };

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

/**
 * Who is applying the current op, and its random seed. Multiplayer ops carry both, so a guest's
 * prediction and the host's application agree: ids come from the seat's own counter and dice or
 * shuffles from the op's seed, whatever order the host interleaves them in.
 */
export interface OpCtx { by: number; rnd?: number }
let ctx: OpCtx = { by: 0 };
const nextId = (s: TableState, p: string) => {
  if (!ctx.by) return `${p}${s.seq++}`;
  s.seqs ??= {};
  const n = s.seqs[ctx.by] ?? 1;
  s.seqs[ctx.by] = n + 1;
  return `${p}${ctx.by}_${n}`;
};
const ownerOf = (s: TableState, d: Decklet) => (d.cards.length ? s.cards[d.cards[0]]?.owner ?? 0 : null);

/** Apply `op` as seat `c.by`; with `c.rnd`, randomness comes from that seed, not the table's. */
export function applyAs(s: TableState, op: Op, c: OpCtx): Result {
  const prev = ctx;
  const seed = s.seed;
  ctx = c;
  if (c.rnd !== undefined) s.seed = c.rnd >>> 0;
  try {
    return apply(s, op);
  } finally {
    if (c.rnd !== undefined) s.seed = seed;
    ctx = prev;
  }
}
const newDie = (s: TableState): Die => ({ id: nextId(s, 'x'), v: 1 + Math.floor(rand(s) * 6), yaw: (rand(s) - 0.5) * 0.6 });
const FLIP_Y = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/**
 * turnOver turns the group's frame over without changing the look: re-express a piece's pose
 * (yaw about +Z, then its rest) in the flipped frame as its other rest (`flip`) and a new yaw.
 */
function relabelPiece(pd: PieceDef, x: Die) {
  const r = pd.flip[x.v] ?? x.v;
  const want = FLIP_Y.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(Z_AXIS, x.yaw)).multiply(new THREE.Quaternion(...pd.rests[x.v]));
  // want = yaw' · rest[r]  ⇒  yaw' = want · rest[r]⁻¹, a turn about +Z when the up axes match.
  const yq = want.multiply(new THREE.Quaternion(...pd.rests[r]).invert());
  x.v = r;
  x.yaw = 2 * Math.atan2(yq.z, yq.w);
}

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
        s.cards[id] = ctx.by ? { id, def, face: 0, owner: ctx.by } : { id, def, face: 0 };
        return id;
      });
      if (!ids.length) return { ok: false, why: 'empty deck' };
      if (op.shuffle) shuffleInPlace(s, ids);
      const id = nextId(s, 'd');
      s.decklets[id] = { id, cards: ids, faceUp: op.faceUp, tapped: false, layout: { kind: 'stack' }, pos: op.pos, quat: op.quat, tabled: op.tabled, rev: 0 };
      const size = s.defs[s.cards[ids[0]].def].size;
      if (size) s.decklets[id].size = [...size];
      return { ok: true, created: id };
    }
    case 'draw': {
      const src = get(op.from);
      if (!src || src.kind || !src.cards.length) return { ok: false, why: 'no source' };
      const [card] = src.cards.splice(index(src, op.at, false), 1);
      const id = nextId(s, 'd');
      // A drawn card keeps the source's facing: from a face-down deck it comes off face-down.
      s.decklets[id] = { id, cards: [card], faceUp: src.faceUp, tapped: false, layout: { kind: 'stack' }, pos: [...src.pos], quat: [...src.quat], tabled: false, rev: 0 };
      if (src.size) s.decklets[id].size = [...src.size];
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
      // Thrown dice gather back into their grid once picked up and set down.
      if (d.dice?.some(x => x.at)) { d.dice = d.dice.map(({ at: _, ...x }) => x); d.rev++; }
      return { ok: true };
    }
    case 'merge': {
      const src = get(op.src);
      const dst = get(op.dst);
      if (!src || !dst || src === dst) return { ok: false, why: 'bad merge' };
      if (src.kind || dst.kind) {
        if (src.kind !== 'dice' || dst.kind !== 'dice') return { ok: false, why: 'items only merge dice into dice' };
        if (src.piece?.key !== dst.piece?.key) return { ok: false, why: 'different pieces' };
        const room = DICE_MAX - dst.dice!.length;
        if (room < src.dice!.length) return { ok: false, why: 'dice full' };
        dst.dice = [...dst.dice!, ...src.dice!].map(({ at: _, ...x }) => x);
        delete s.decklets[src.id];
        dst.rev++;
        return { ok: true };
      }
      const a = ownerOf(s, src), b = ownerOf(s, dst);
      if (a !== null && b !== null && a !== b) return { ok: false, why: "another player's cards" };
      if (String(src.size ?? '') !== String(dst.size ?? '')) return { ok: false, why: 'cards of another size' };
      const moving = src.faceUp === dst.faceUp ? src.cards : [...src.cards].reverse();
      dst.cards.splice(index(dst, op.at, true), 0, ...moving);
      delete s.decklets[src.id];
      dst.rev++;
      return { ok: true };
    }
    case 'tap': {
      const d = get(op.d);
      if (!d || d.kind) return { ok: false, why: 'no card decklet' };
      d.tapped = !d.tapped;
      return { ok: true };
    }
    case 'flipFace': {
      const d = get(op.d);
      if (!d) return { ok: false, why: 'no decklet' };
      if (op.card ? !d.cards.includes(op.card) : d.cards.length !== 1) return { ok: false, why: op.card ? 'card not in decklet' : 'not a single' };
      const c = s.cards[op.card ?? d.cards[0]];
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
      // Dice: the face that was on -Z is now on +Z.
      const pd = d.piece && s.pieces?.[d.piece.key];
      d.dice?.forEach(x => { if (pd) relabelPiece(pd, x); else { x.v = 7 - x.v; x.yaw = -x.yaw; } });
      const q = new THREE.Quaternion(...d.quat).multiply(FLIP_Y);
      d.quat = [q.x, q.y, q.z, q.w];
      d.rev++;
      return { ok: true };
    }
    case 'shuffle': {
      const d = get(op.d);
      if (!d || d.kind) return { ok: false, why: 'no card decklet' };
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
    case 'spawnItem': {
      const id = nextId(s, 'd');
      const d: Decklet = { id, kind: op.kind, cards: [], faceUp: true, tapped: false, layout: { kind: 'stack' }, pos: op.pos, quat: op.quat, tabled: op.tabled, rev: 0 };
      if (op.kind === 'bag') d.bag = op.bag ?? 'counter';
      if (op.kind === 'counter') d.counter = op.counter ?? 1;
      if (op.kind === 'dice') d.dice = [newDie(s)];
      if (op.kind === 'note') d.note = { w: op.w ?? 0.063, h: op.h ?? 0.088, strokes: [] };
      s.decklets[id] = d;
      return { ok: true, created: id };
    }
    case 'spawnPieces': {
      const pd = op.def;
      if (!pd?.key || !pd.rests?.length || !(op.n >= 1)) return { ok: false, why: 'bad piece' };
      (s.pieces ??= {})[pd.key] = pd;
      const id = nextId(s, 'd');
      const rest = Math.max(0, Math.min(pd.rests.length - 1, op.rest ?? 0));
      const dice = Array.from({ length: Math.min(op.n, DICE_MAX) }, () => ({ id: nextId(s, 'x'), v: rest, yaw: 0 }));
      s.decklets[id] = { id, kind: 'dice', dice, piece: { key: pd.key, foot: pd.foot, h: pd.h }, cards: [], faceUp: true, tapped: false, layout: { kind: 'stack' }, pos: op.pos, quat: op.quat, tabled: op.tabled, rev: 0 };
      return { ok: true, created: id };
    }
    case 'remove': {
      const d = get(op.d);
      if (!d || !d.kind || d.kind === 'bag') return { ok: false, why: 'not a removable item' };
      delete s.decklets[op.d];
      return { ok: true };
    }
    case 'setCounter': {
      const d = get(op.d);
      if (!d || d.kind !== 'counter') return { ok: false, why: 'not a counter' };
      d.counter = Math.round(op.value);
      d.rev++;
      return { ok: true };
    }
    case 'moveDie': {
      const src = get(op.from);
      const die = src?.dice?.find(x => x.id === op.die);
      if (!src || !die) return { ok: false, why: 'no such die' };
      let dst = op.to ? get(op.to) : undefined;
      if (op.to && (!dst || dst.kind !== 'dice' || dst === src)) return { ok: false, why: 'bad destination' };
      if (dst && dst.piece?.key !== src.piece?.key) return { ok: false, why: 'different pieces' };
      if (dst && dst.dice!.length >= DICE_MAX) return { ok: false, why: 'dice full' };
      if (!dst && src.dice!.length === 1) return { ok: false, why: 'already alone' };
      src.dice = src.dice!.filter(x => x !== die);
      let created: string | undefined;
      if (!dst) {
        created = nextId(s, 'd');
        dst = { id: created, kind: 'dice', dice: [], cards: [], faceUp: true, tapped: false, layout: { kind: 'stack' }, pos: op.pos ?? [...src.pos], quat: op.quat ?? [...src.quat], tabled: false, rev: 0 };
        if (src.piece) dst.piece = { ...src.piece };
        s.decklets[created] = dst;
      }
      dst.dice = [...dst.dice!, die].map(({ at: _, ...x }) => x);
      dst.rev++;
      if (!src.dice!.length) delete s.decklets[src.id]; else { src.dice = src.dice!.map(({ at: _, ...x }) => x); src.rev++; }
      return { ok: true, created };
    }
    case 'roll': {
      const d = get(op.d);
      if (!d || d.kind !== 'dice' || d.piece) return { ok: false, why: 'not dice' };
      const given = op.dice && op.dice.length === d.dice!.length ? op.dice : null;
      d.dice = d.dice!.map((x, i) => given
        ? { id: x.id, v: Math.max(1, Math.min(6, Math.round(given[i].v))), yaw: +given[i].yaw || 0, at: [+given[i].at[0] || 0, +given[i].at[1] || 0] }
        : { id: x.id, v: 1 + Math.floor(rand(s) * 6), yaw: (rand(s) - 0.5) * 0.6 });
      d.pos = [...op.pos]; d.quat = [...op.quat]; d.tabled = true; d.faceUp = true;
      d.rev++;
      return { ok: true };
    }
    case 'stroke': {
      const d = get(op.d);
      if (!d || d.kind !== 'note') return { ok: false, why: 'not a note' };
      if (d.note!.strokes.length >= NOTE_MAX_STROKES) return { ok: false, why: 'note full' };
      if (op.pts.length < 2) return { ok: false, why: 'empty stroke' };
      d.note!.strokes.push(op.pts.map(v => Math.max(0, Math.min(10000, Math.round(v)))));
      d.rev++;
      return { ok: true };
    }
    case 'resizeNote': {
      const d = get(op.d);
      if (!d || d.kind !== 'note') return { ok: false, why: 'not a note' };
      const c = (v: number) => Math.max(NOTE_MIN, Math.min(NOTE_MAX, v));
      d.note!.w = c(op.w); d.note!.h = c(op.h); d.pos = [...op.pos];
      d.rev++;
      return { ok: true };
    }
  }
}

/** The card whose front is visible on a decklet face, if any. */
export function visibleCard(s: TableState, d: Decklet, face: 'top' | 'bottom', cell: number): string | null {
  if (d.layout.kind === 'grid' && cell >= 0) return d.faceUp ? d.cards[cell] ?? null : null;
  if (face === 'top') return d.faceUp ? d.cards[0] : null;
  return d.faceUp ? null : d.cards[d.cards.length - 1];
}
