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
export const TABLE = { w: 1.2, d: 0.8 };
export const MAT = { w: 0.61, d: 0.355 };

export function setCardScale(s: number) {
  CARD_SCALE = s;
  CARD_W = BASE_W * s;
  CARD_H = BASE_H * s;
}
