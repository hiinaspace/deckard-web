// Physical sizes in meters. Table space: origin at the table-top center, +Y up, player at +Z.
// Cards are 63 x 88 mm at scale 1. Headset displays can't resolve card text at real size, so
// the card scale is a user setting; these are live ES bindings, so readers see the new value.
const BASE_W = 0.063;
const BASE_H = 0.088;
export let CARD_SCALE = 1;
export let CARD_W = BASE_W;
export let CARD_H = BASE_H;
export const CARD_T = 0.0004; // per-card stack thickness (sleeved-ish)
export const GRID_DZ = 0.0003; // depth step between overlapping cards in a grid
/**
 * Table space is seat 0's frame (seat 0 at +Z). The shared table's centre is CENTER: the mat runs
 * from seat 0's near edge (z 0.18) across to the far seat's, and other seats turn about CENTER.
 */
export const CENTER = { x: 0, z: -0.18 };
export const TABLE = { w: 1.2, d: 1.16 };
export const MAT = { w: 0.7, d: 0.72 };
/** One player's deck spots (left pile, right library), as seen from their seat. */
export const DECK_X = 0.225;

/** Card width and height (m, at the current card scale) for a decklet: its pack's size, else Magic's. */
export function cardWH(d: { size?: [number, number] }): [number, number] {
  return d.size ? [d.size[0] * CARD_SCALE, d.size[1] * CARD_SCALE] : [CARD_W, CARD_H];
}

export function setCardScale(s: number) {
  CARD_SCALE = s;
  CARD_W = BASE_W * s;
  CARD_H = BASE_H * s;
}
