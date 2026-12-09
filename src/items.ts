import type { Decklet } from './table';

// Sizes and layouts for the non-card items, after Udon's: 2 cm d6s in a centre-first 3×3 grid
// at 1.7× pitch, ~3.5 cm counter chips, card-sized notecards, and the bags that hand them out.

export const DIE = 0.02;
export const DIE_PITCH = DIE * 1.7;
export const COUNTER_R = 0.017;
export const COUNTER_T = 0.006;
export const BAG = { w: 0.085, h: 0.065, t: 0.028 };
/** Counter adjust: one step per this much hand height. */
export const COUNTER_STEP_M = 0.02;

// Udon's slot order: centre, left, right, bottom-middle, top-middle, then the corners.
const SLOTS: [number, number][] = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];

/** Decklet-local centre of die i (on the XY plane; the die sits on z = 0..DIE). */
export function dieSlot(i: number, pitch = DIE_PITCH) {
  const [c, r] = SLOTS[i] ?? [0, 0];
  return { x: c * pitch, y: r * pitch };
}

/** Footprint and height of one die or piece in a dice decklet. */
export const pieceSize = (d: Decklet) => d.piece ? { foot: d.piece.foot, h: d.piece.h } : { foot: DIE, h: DIE };

/** Where die i sits in its decklet: where it came to rest after a throw, else its grid slot. */
export function diePos(d: Decklet, i: number) {
  const at = d.dice?.[i]?.at;
  return at ? { x: at[0], y: at[1] } : dieSlot(i, d.piece ? d.piece.foot * 1.15 : DIE_PITCH);
}

export function itemExtents(d: Decklet): { hx: number; hy: number; thick: number } {
  switch (d.kind) {
    case 'bag': return { hx: BAG.w / 2, hy: BAG.h / 2, thick: BAG.t };
    case 'counter': return { hx: COUNTER_R, hy: COUNTER_R, thick: COUNTER_T };
    case 'note': return { hx: d.note!.w / 2, hy: d.note!.h / 2, thick: 0.0006 };
    case 'dice': {
      const { foot, h } = pieceSize(d);
      let hx = foot / 2, hy = foot / 2;
      d.dice!.forEach((_, i) => { const s = diePos(d, i); hx = Math.max(hx, Math.abs(s.x) + foot / 2); hy = Math.max(hy, Math.abs(s.y) + foot / 2); });
      return { hx, hy, thick: h };
    }
    default: return { hx: 0.01, hy: 0.01, thick: 0.001 };
  }
}

/** The die nearest a decklet-local point. */
export function nearestDie(d: Decklet, lx: number, ly: number) {
  let best = -1, bd = Infinity;
  d.dice?.forEach((_, i) => { const s = diePos(d, i); const dd = Math.hypot(s.x - lx, s.y - ly); if (dd < bd) { bd = dd; best = i; } });
  return best;
}
