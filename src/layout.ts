import * as dims from './dims';

const CW = () => dims.CARD_W, CH = () => dims.CARD_H;

export interface Cell { x: number; y: number }

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/**
 * Card centers for n cards spread in a w×h rectangle (decklet-local XY, centered).
 * Order is left→right, top→bottom. Later cards overlap earlier ones, so a fan keeps
 * each card's left strip and a multi-row spread keeps each card's top (name) strip.
 */
export function gridLayout(n: number, w: number, h: number, CARD_W = CW(), CARD_H = CH()): Cell[] {
  const out: Cell[] = [];
  if (n <= 0) return out;
  let rows = h < CARD_H * 1.25 ? 1 : Math.min(n, 1 + Math.floor((h - CARD_H) / (CARD_H * 0.28)));
  const cols = Math.ceil(n / rows);
  rows = Math.ceil(n / cols);
  const xp = cols > 1 ? clamp((w - CARD_W) / (cols - 1), CARD_W * 0.15, CARD_W * 1.05) : 0;
  const yp = rows > 1 ? clamp((h - CARD_H) / (rows - 1), CARD_H * 0.22, CARD_H * 1.05) : 0;
  const x0 = -((cols - 1) * xp) / 2;
  const y0 = ((rows - 1) * yp) / 2;
  for (let i = 0; i < n; i++) out.push({ x: x0 + (i % cols) * xp, y: y0 - Math.floor(i / cols) * yp });
  return out;
}

/** Topmost card under a local point, or -1. */
export function gridHit(cells: Cell[], lx: number, ly: number, margin = 0, CARD_W = CW(), CARD_H = CH()): number {
  for (let i = cells.length - 1; i >= 0; i--) {
    const c = cells[i];
    if (Math.abs(lx - c.x) <= CARD_W / 2 + margin && Math.abs(ly - c.y) <= CARD_H / 2 + margin) return i;
  }
  return -1;
}

/** Half extents actually covered by the cards. */
export function gridHalfExtents(cells: Cell[], CARD_W = CW(), CARD_H = CH()) {
  let hx = CARD_W / 2;
  let hy = CARD_H / 2;
  for (const c of cells) {
    hx = Math.max(hx, Math.abs(c.x) + CARD_W / 2);
    hy = Math.max(hy, Math.abs(c.y) + CARD_H / 2);
  }
  return { hx, hy };
}
