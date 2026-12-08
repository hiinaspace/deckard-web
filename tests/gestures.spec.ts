import { expect, test, type Page } from '@playwright/test';

type V3 = [number, number, number];
interface D { id: string; n: number; faceUp: boolean; tapped: boolean; tabled: boolean; layout: string; pos: V3; heldBy: string | null; top?: string; order: string; faces: number[] }
interface S { decklets: D[]; hands: Record<string, { hover: { d: string; cell: number } | null; held: string | null }>; session: unknown; previews: { hand: string; card: string }[]; ops: string[] }

const LIB: V3 = [0.225, 0.01, 0.04];
const PILE: V3 = [-0.225, 0.01, 0.04];

async function boot(page: Page) {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  await page.evaluate(() => (window as any).__deckard.loadFixture());
  return {
    hand: (n: 'left' | 'right', s: { tip?: V3; trigger?: boolean; grip?: boolean; roll?: number; pitch?: number; gripPitch?: number }) =>
      page.evaluate(([n, s]) => (window as any).__deckard.hand(n, s), [n, s] as const),
    frames: (k: number): Promise<S> => page.evaluate(k => (window as any).__deckard.frames(k), k),
    cellPos: (id: string, i = -1): Promise<V3> => page.evaluate(([id, i]) => (window as any).__deckard.cellPos(id, i), [id, i] as const),
  };
}

const lib = (s: S) => s.decklets.find(d => d.n > 20)!;
const pile = (s: S) => s.decklets.find(d => d.faceUp && d.n >= 7)!;
const held = (s: S, h: string) => s.decklets.find(d => d.heldBy === h);

test('draw from the library, place on the table, quick-click taps it', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: LIB, trigger: false, grip: false });
  let s = await t.frames(40);
  expect(s.hands.right.hover?.d).toBe(lib(s).id);
  await t.hand('right', { trigger: true });
  s = await t.frames(4);
  expect(lib(s).n).toBe(31);
  expect(held(s, 'right')?.n).toBe(1);
  // The library is face-down, so the card comes off face-down and is set down that way.
  expect(held(s, 'right')?.faceUp).toBe(false);
  await t.hand('right', { tip: [0, 0.01, 0.12] });
  await t.frames(50);
  await t.hand('right', { trigger: false });
  s = await t.frames(3);
  const card = s.decklets.find(d => d.n === 1)!;
  expect(card.tabled).toBe(true);
  expect(card.faceUp).toBe(false);
  expect(Math.abs(card.pos[0])).toBeLessThan(0.01);
  // Quick click on it taps; a second click untaps.
  await t.hand('right', { trigger: true });
  await t.frames(4);
  await t.hand('right', { trigger: false });
  s = await t.frames(3);
  expect(s.decklets.find(d => d.id === card.id)!.tapped).toBe(true);
  expect(s.decklets.find(d => d.id === card.id)!.tabled).toBe(true);
});

test('release a drawn card over another stack merges it on top', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: LIB, trigger: false });
  await t.frames(40);
  await t.hand('right', { trigger: true });
  let s = await t.frames(4);
  const drawn = held(s, 'right')!.order;
  await t.hand('right', { tip: PILE });
  await t.frames(50);
  await t.hand('right', { trigger: false });
  s = await t.frames(3);
  expect(pile(s).n).toBe(9);
  expect(pile(s).order.split(',')[0]).toBe(drawn);
  expect(s.decklets.length).toBe(2);
});

test('turning a drawn (face-down) card over before setting it down places it face-up', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: LIB, trigger: false });
  await t.frames(40);
  await t.hand('right', { trigger: true });
  await t.frames(30);
  // Lift, roll the hand over (gradually, as a wrist does), then set it down.
  await t.hand('right', { tip: [0, 0.15, 0.12] });
  await t.frames(30);
  for (const roll of [45, 90, 135, 180]) { await t.hand('right', { roll }); await t.frames(10); }
  await t.hand('right', { tip: [0, 0.01, 0.12], roll: 180 });
  await t.frames(40);
  await t.hand('right', { trigger: false });
  const s = await t.frames(3);
  const card = s.decklets.find(d => d.n === 1)!;
  expect(card.tabled).toBe(true);
  expect(card.faceUp).toBe(true);
});

test('two-hand pull-apart spreads the pile; the free hand plucks a chosen card', async ({ page }) => {
  const t = await boot(page);
  const order0 = pile(await t.frames(1)).order.split(',');
  await t.hand('right', { tip: [-0.2, 0.01, 0.04], grip: false });
  await t.hand('left', { tip: [-0.25, 0.01, 0.04], grip: false });
  await t.frames(40);
  await t.hand('right', { grip: true });
  await t.frames(3);
  await t.hand('left', { grip: true });
  let s = await t.frames(3);
  expect(s.session).not.toBeNull();
  await t.hand('left', { tip: [-0.4, 0.25, 0.1] });
  await t.hand('right', { tip: [0.05, 0.25, 0.1] });
  s = await t.frames(50);
  expect(pile(s).layout).toBe('grid');
  await t.hand('left', { grip: false });
  s = await t.frames(3);
  expect(s.session).toBeNull();
  expect(pile(s).heldBy).toBe('right');
  expect(pile(s).layout).toBe('grid');
  const target = await t.cellPos(pile(s).id, 2);
  await t.hand('left', { tip: target });
  s = await t.frames(50);
  expect(s.hands.left.hover?.cell).toBe(2);
  await t.hand('left', { trigger: true });
  s = await t.frames(4);
  expect(held(s, 'left')!.order).toBe(order0[2]);
  expect(pile(s).n).toBe(7);
});

test('pushing the hands back together collapses the spread to a stack', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [-0.2, 0.01, 0.04] });
  await t.hand('left', { tip: [-0.25, 0.01, 0.04] });
  await t.frames(40);
  await t.hand('right', { grip: true });
  await t.frames(3);
  await t.hand('left', { grip: true });
  await t.frames(3);
  await t.hand('left', { tip: [-0.4, 0.2, 0.1] });
  await t.hand('right', { tip: [0.0, 0.2, 0.1] });
  let s = await t.frames(50);
  expect(pile(s).layout).toBe('grid');
  await t.hand('left', { tip: [-0.23, 0.2, 0.1] });
  await t.hand('right', { tip: [-0.17, 0.2, 0.1] });
  s = await t.frames(50);
  expect(pile(s).layout).toBe('stack');
});

test('face-down library does not spread', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [0.25, 0.01, 0.04] });
  await t.hand('left', { tip: [0.2, 0.01, 0.04] });
  await t.frames(40);
  await t.hand('right', { grip: true });
  await t.frames(3);
  await t.hand('left', { grip: true });
  await t.frames(3);
  await t.hand('left', { tip: [0.0, 0.2, 0.1] });
  await t.hand('right', { tip: [0.4, 0.2, 0.1] });
  const s = await t.frames(50);
  expect(lib(s).layout).toBe('stack');
});

test('shaking a gripped deck shuffles it', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: LIB });
  let s = await t.frames(40);
  const before = lib(s).order;
  await t.hand('right', { grip: true });
  await t.frames(3);
  for (let i = 0; i < 12; i++) {
    await t.hand('right', { tip: [0.225 + (i % 2 ? 0.06 : -0.06), 0.15, 0.04] });
    await t.frames(3);
  }
  s = await t.frames(1);
  expect(s.ops).toContain('shuffle');
  expect(lib(s).order).not.toBe(before);
  expect(lib(s).n).toBe(32);
});

test('quick click on a card held in the other hand flips a double-faced card', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: PILE });
  await t.frames(40);
  await t.hand('right', { trigger: true });
  await t.frames(4);
  await t.hand('right', { tip: [0.05, 0.2, 0.15] });
  let s = await t.frames(50);
  const card = held(s, 'right')!;
  expect(card.top).toContain('Moonlit');
  await t.hand('left', { tip: await t.cellPos(card.id) });
  s = await t.frames(40);
  expect(s.hands.left.hover?.d).toBe(card.id);
  await t.hand('left', { trigger: true });
  await t.frames(4);
  await t.hand('left', { trigger: false });
  s = await t.frames(3);
  expect(s.decklets.find(d => d.id === card.id)!.faces[0]).toBe(1);
});

test('hovering a face-up card previews it; a face-down library does not', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: PILE });
  let s = await t.frames(40);
  expect(s.previews.map(p => p.hand)).toEqual(['right']);
  await t.hand('right', { tip: LIB });
  s = await t.frames(40);
  expect(s.previews).toEqual([]);
});

test('lifted deck: the second controller can grip beside it, not on its face', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [-0.225, 0.01, 0.04] });
  await t.hand('left', { tip: [-0.45, 0.1, 0.25] });
  await t.frames(40);
  await t.hand('right', { grip: true });
  await t.frames(3);
  await t.hand('right', { tip: [-0.1, 0.2, 0.15] });
  await t.frames(40);
  const c = await t.cellPos(pile(await t.frames(1)).id);
  // 6 cm off to the side of the held deck, where a real controller can be.
  await t.hand('left', { tip: [c[0] - 0.06, c[1], c[2]] });
  let s = await t.frames(30);
  expect(s.hands.left.hover?.d).toBe(pile(s).id);
  await t.hand('left', { grip: true });
  s = await t.frames(3);
  expect(s.session).not.toBeNull();
  await t.hand('left', { tip: [c[0] - 0.25, c[1] + 0.05, c[2]] });
  await t.hand('right', { tip: [0.1, 0.2, 0.15] });
  s = await t.frames(50);
  expect(pile(s).layout).toBe('grid');
});

test('pulling apart a face-down deck buzzes both hands and says why', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [0.25, 0.01, 0.04] });
  await t.hand('left', { tip: [0.2, 0.01, 0.04] });
  await t.frames(40);
  await t.hand('right', { grip: true });
  await t.frames(3);
  await t.hand('left', { grip: true });
  await t.frames(3);
  await t.hand('left', { tip: [0.0, 0.2, 0.1] });
  await t.hand('right', { tip: [0.4, 0.2, 0.1] });
  await t.frames(50);
  // The second buzz of each pair comes from a timer, so poll rather than sleep.
  await expect.poll(() => page.evaluate(() => (window as any).__deckard.haptics().filter((h: any) => h.amp === 0.7).length)).toBe(4);
  const ev = await page.evaluate(() => (window as any).__deckard.xr().events);
  expect(ev).toContain('spread refused: deck is face-down');
});

test('a short pull fans the deck but snaps back on release; a long pull holds', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [-0.2, 0.01, 0.04] });
  await t.hand('left', { tip: [-0.25, 0.01, 0.04] });
  await t.frames(40);
  await t.hand('right', { grip: true });
  await t.frames(3);
  await t.hand('left', { grip: true });
  await t.frames(3);
  // 5 cm start separation + 7 cm: past spreadStartM, short of spreadCommitM.
  await t.hand('left', { tip: [-0.285, 0.1, 0.1] });
  await t.hand('right', { tip: [-0.165, 0.1, 0.1] });
  let s = await t.frames(40);
  expect(pile(s).layout).toBe('grid');
  await t.hand('left', { grip: false });
  s = await t.frames(3);
  expect(pile(s).layout).toBe('stack');
  expect(pile(s).heldBy).toBe('right');
  // Again, past the commit point: it stays spread after letting go with one hand.
  await t.hand('left', { tip: [-0.25, 0.1, 0.1] });
  await t.hand('right', { tip: [-0.2, 0.1, 0.1] });
  await t.frames(40);
  await t.hand('left', { grip: true });
  await t.frames(3);
  await t.hand('left', { tip: [-0.4, 0.15, 0.1] });
  await t.hand('right', { tip: [-0.05, 0.15, 0.1] });
  await t.frames(40);
  await t.hand('left', { grip: false });
  s = await t.frames(3);
  expect(pile(s).layout).toBe('grid');
  const ev: string[] = await page.evaluate(() => (window as any).__deckard.xr().events);
  expect(ev.filter(e => e === 'spread').length).toBe(1);
});

test('a spread held in one hand: the other grips near it (not on a card) and collapses it', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [-0.2, 0.01, 0.04] });
  await t.hand('left', { tip: [-0.25, 0.01, 0.04] });
  await t.frames(40);
  await t.hand('right', { grip: true }); await t.frames(3);
  await t.hand('left', { grip: true }); await t.frames(3);
  await t.hand('left', { tip: [-0.42, 0.15, 0.1] });
  await t.hand('right', { tip: [-0.02, 0.15, 0.1] });
  await t.frames(40);
  await t.hand('left', { grip: false });
  await t.hand('left', { tip: [-0.6, 0.3, 0.3] });
  let s = await t.frames(20);
  expect(pile(s).layout).toBe('grid');
  expect(s.session).toBeNull();
  // Past the spread's bottom edge (in its own plane), 5 cm clear of any card.
  const c = await t.cellPos(pile(s).id, 0);
  const ax = await page.evaluate(id => (window as any).__deckard.axes(id), pile(s).id) as { y: V3 };
  const k = 0.088 / 2 + 0.05;
  await t.hand('left', { tip: [c[0] - ax.y[0] * k, c[1] - ax.y[1] * k, c[2] - ax.y[2] * k] });
  s = await t.frames(30);
  expect(s.hands.left.hover?.d).toBe(pile(s).id);
  await t.hand('left', { grip: true }); s = await t.frames(3);
  expect(s.session).not.toBeNull();
  await t.hand('left', { tip: [-0.08, 0.15, 0.1] });
  await t.hand('right', { tip: [0.03, 0.15, 0.1] });
  s = await t.frames(40);
  expect(pile(s).layout).toBe('stack');
});

test('a drawn card is held from the pointing frame: upright and facing the player', async ({ page }) => {
  const t = await boot(page);
  // Grip -Z runs up the handle, as OpenXR defines it on Index-style controllers.
  // From the face-up pile: a drawn card keeps its source's facing (Udon spawns it at the stack's rotation).
  await t.hand('right', { tip: [PILE[0], 0.03, PILE[2]], gripPitch: 90 });
  await t.frames(40);
  await t.hand('right', { trigger: true, gripPitch: 90 }); await t.frames(4);
  await t.hand('right', { tip: [-0.1, 0.25, 0.25], gripPitch: 90 });
  await t.frames(60);
  // The card's front should point back toward the head, card up (local +Y) roughly up.
  const r = await page.evaluate(() => (window as any).__deckard.heldAxes('right'));
  expect(r.front[2]).toBeGreaterThan(0.5);
  expect(r.front[1]).toBeGreaterThan(0.2); // tipped up toward the eyes, not face-down
  expect(r.up[1]).toBeGreaterThan(0.5);
});

test('a face-down deck turned over in the hands spreads: what you see is what it is', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [0.25, 0.01, 0.04] });
  await t.hand('left', { tip: [0.2, 0.01, 0.04] });
  await t.frames(40);
  await t.hand('right', { grip: true });
  await t.frames(3);
  await t.hand('left', { grip: true });
  await t.frames(3);
  // Lift and roll both hands over, so the card faces on the bottom point up at the head.
  await t.hand('right', { tip: [0.25, 0.2, 0.1], roll: 180 });
  await t.hand('left', { tip: [0.2, 0.2, 0.1], roll: 180 });
  await t.frames(30);
  await t.hand('left', { tip: [0.0, 0.2, 0.1], roll: 180 });
  await t.hand('right', { tip: [0.4, 0.2, 0.1], roll: 180 });
  const s = await t.frames(50);
  const ev = await page.evaluate(() => (window as any).__deckard.xr().events) as string[];
  expect(ev.some(e => e.startsWith('turned over'))).toBe(true);
  expect(ev).not.toContain('spread refused: deck is face-down');
  const d = s.decklets.find(x => x.n === 32)!;
  expect(d.faceUp).toBe(true);
  expect(d.layout).toBe('grid');
});

test('a deck held in one hand and turned over becomes face-up', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: LIB });
  await t.frames(40);
  await t.hand('right', { grip: true }); await t.frames(3);
  await t.hand('right', { tip: [0.2, 0.2, 0.1] }); await t.frames(20);
  for (const roll of [45, 90, 135, 180]) { await t.hand('right', { roll }); await t.frames(10); }
  const s = await t.frames(5);
  expect(held(s, 'right')?.faceUp).toBe(true);
  const ev = await page.evaluate(() => (window as any).__deckard.xr().events) as string[];
  expect(ev.some(e => e.startsWith('turned over'))).toBe(true);
});

test('a drawn card peels up: flat on the deck, tilting toward you with height, about 40° at full lift', async ({ page }) => {
  const t = await boot(page);
  const ax = () => page.evaluate(() => (window as any).__deckard.heldAxes('right'));
  const tiltOf = (r: { front: V3 }) => Math.acos(Math.min(1, Math.abs(r.front[1]))) * 180 / Math.PI;
  await t.hand('right', { tip: LIB }); await t.frames(40);
  await t.hand('right', { trigger: true }); await t.frames(5);
  let r = await ax();
  expect(r.faceUp).toBe(false); // off a face-down library: face-down
  expect(r.front[1]).toBeLessThan(-0.99); // still flat on the deck, front down
  // Far side of the table: the head is ~65° from straight up, so a 40° tilt doesn't latch face-on.
  await t.hand('right', { tip: [LIB[0], 0.05, -0.4] }); await t.frames(60);
  const half = tiltOf(await ax());
  expect(half).toBeGreaterThan(10);
  expect(half).toBeLessThan(30);
  await t.hand('right', { tip: [LIB[0], 0.12, -0.4] }); await t.frames(60);
  r = await ax();
  expect(tiltOf(r)).toBeGreaterThan(35);
  expect(tiltOf(r)).toBeLessThan(45);
  expect(r.front[2]).toBeGreaterThan(0.4); // the front turns toward the player (+Z, where the head is)
  expect(r.upright).toBe(false);
});

test('two single cards merge into a fan, and each added card widens it', async ({ page }) => {
  const t = await boot(page);
  const A: V3 = [0, 0.01, 0.12];
  const drawTo = async (to: V3) => {
    await t.hand('right', { tip: LIB }); await t.frames(40);
    await t.hand('right', { trigger: true }); await t.frames(4);
    await t.hand('right', { tip: [to[0], 0.08, to[2]] }); await t.frames(30);
    await t.hand('right', { tip: to }); await t.frames(20);
    await t.hand('right', { trigger: false }); return t.frames(5);
  };
  const before = new Set((await t.frames(1)).decklets.map(d => d.id));
  await drawTo(A);
  let s = await drawTo(A);
  const fan = () => s.decklets.find(d => !before.has(d.id)) as D & { w: number };
  expect(s.decklets.length).toBe(before.size + 1);
  expect(fan().layout).toBe('grid');
  expect(fan().n).toBe(2);
  const w2 = fan().w;
  s = await drawTo([A[0] + 0.02, 0.01, A[2]]);
  expect(fan().n).toBe(3);
  expect(fan().w).toBeGreaterThan(w2 * 1.3);
  const ops = s.ops.join(' ');
  expect(ops).toContain('setLayout');
});

test('a spread stays in the plane the deck was held in, not turned to face the camera', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [-0.2, 0.01, 0.04] });
  await t.hand('left', { tip: [-0.25, 0.01, 0.04] });
  await t.frames(40);
  await t.hand('right', { grip: true }); await t.frames(3);
  await t.hand('left', { grip: true });
  let s = await t.frames(3);
  const id = pile(s).id;
  const before = await page.evaluate(id => (window as any).__deckard.axes(id), id) as { z: V3 };
  await t.hand('left', { tip: [-0.42, 0.15, 0.1] });
  await t.hand('right', { tip: [-0.02, 0.15, 0.1] });
  s = await t.frames(40);
  expect(pile(s).layout).toBe('grid');
  const after = await page.evaluate(id => (window as any).__deckard.axes(id), id) as { z: V3 };
  const dot = before.z[0] * after.z[0] + before.z[1] * after.z[1] + before.z[2] * after.z[2];
  expect(dot).toBeGreaterThan(0.95);
});

test('turning a card face-on during the peel-up latches it upright, not left at an odd angle', async ({ page }) => {
  const t = await boot(page);
  const ax = () => page.evaluate(() => (window as any).__deckard.heldAxes('right'));
  await t.hand('right', { tip: [PILE[0], 0.03, PILE[2]] }); await t.frames(40);
  await t.hand('right', { trigger: true }); await t.frames(5);
  // Lift only 3 cm (inside the 8 cm ease), then turn the wrist toward the face.
  await t.hand('right', { tip: [PILE[0], 0.06, PILE[2]] }); await t.frames(20);
  for (const pitch of [10, 20]) { await t.hand('right', { pitch }); await t.frames(8); }
  // Still inside the ease (the card has risen ~6 cm of 8), but turned toward the face: latched.
  expect((await ax()).upright).toBe(true);
  for (const pitch of [30, 40]) { await t.hand('right', { pitch }); await t.frames(8); }
  await t.frames(60);
  const r = await ax();
  expect(r.upright).toBe(true);
  const head = r.head as V3;
  const s = await t.frames(1);
  const p = held(s, 'right')!.pos;
  const v = [head[0] - p[0], head[1] - p[1], head[2] - p[2]];
  const len = Math.hypot(...v);
  const dot = (r.front[0] * v[0] + r.front[1] * v[1] + r.front[2] * v[2]) / len;
  // Within the latch zone; the wrist kept turning ~10° after it latched, which turns the card too.
  expect(dot).toBeGreaterThan(Math.cos(25 * Math.PI / 180));
});

test('the preview of a double-faced card has a Transform button the other hand presses by pointing', async ({ page }) => {
  const t = await boot(page);
  // The pile's top card is the double-faced fixture (Moonlit Ward // Howling Warden).
  await t.hand('right', { tip: [PILE[0], 0.03, PILE[2]] });
  await t.hand('left', { tip: [-0.5, 0.3, 0.4] });
  let s = await t.frames(60);
  expect(s.previews.some(p => p.hand === 'right')).toBe(true);
  const btn = await page.evaluate(() => (window as any).__deckard.transformButton('right')) as V3 | null;
  expect(btn).not.toBeNull();
  const faces0 = pile(s).faces[0];
  // Left fingertip 10 cm toward the viewer from the button, pointing (-Z) at it.
  await t.hand('left', { tip: [btn![0], btn![1], btn![2] + 0.1] }); s = await t.frames(40);
  await t.hand('left', { trigger: true }); s = await t.frames(3);
  await t.hand('left', { trigger: false }); s = await t.frames(3);
  expect(pile(s).faces[0]).toBe(1 - faces0);
  expect(pile(s).n).toBe(8); // nothing drawn by that trigger
  expect(s.hands.left.held).toBeNull();
});

test('shaking an upright double-faced card transforms it', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: [PILE[0], 0.03, PILE[2]] }); await t.frames(40);
  await t.hand('right', { trigger: true }); await t.frames(5);
  await t.hand('right', { tip: [0, 0.25, 0.15] }); await t.frames(60);
  let s = await t.frames(1);
  const c = held(s, 'right')!;
  expect((await page.evaluate(() => (window as any).__deckard.heldAxes('right'))).upright).toBe(true);
  const face0 = c.faces[0];
  for (let i = 0; i < 12; i++) {
    await t.hand('right', { tip: [i % 2 ? 0.06 : -0.06, 0.25, 0.15] });
    await t.frames(3);
  }
  s = await t.frames(1);
  expect(held(s, 'right')!.faces[0]).toBe(1 - face0);
  expect(s.ops).not.toContain('shuffle');
});

test('both grips on nothing show a ghost table that follows the hands; letting go moves the table there', async ({ page }) => {
  const t = await boot(page);
  const pose = () => page.evaluate(() => (window as any).__deckard.tablePose()) as Promise<{ pos: V3; yaw: number; ghost: { pos: V3; yaw: number } | null }>;
  await t.hand('left', { tip: [-0.15, 0.3, 0.3] }); await t.hand('right', { tip: [0.15, 0.3, 0.3] }); await t.frames(30);
  const p0 = await pose();
  await t.hand('left', { grip: true }); await t.hand('right', { grip: true }); await t.frames(30);
  expect((await pose()).ghost).not.toBeNull();
  expect(p0.pos).toEqual((await pose()).pos); // the table itself has not moved yet
  // Move both hands 10 cm right and turn the pair ~15° (right hand forward).
  await t.hand('left', { tip: [-0.05, 0.3, 0.3 + 0.04] }); await t.hand('right', { tip: [0.25, 0.3, 0.3 - 0.04] }); await t.frames(30);
  const g = (await pose()).ghost!;
  expect(g.yaw).toBeGreaterThan(0.2);
  // The table turns about the hands' starting midpoint (0, 0.3, 0.3) and moves 10 cm with them.
  expect(g.pos[0]).toBeCloseTo(0.1 - 0.3 * Math.sin(g.yaw), 2);
  expect(g.pos[2]).toBeCloseTo(0.3 - 0.3 * Math.cos(g.yaw), 2);
  await t.hand('left', { grip: false }); await t.frames(5);
  const p1 = await pose();
  expect(p1.ghost).toBeNull();
  expect(p1.yaw - p0.yaw).toBeCloseTo(g.yaw, 3);
  expect(Math.hypot(p1.pos[0] - p0.pos[0], p1.pos[2] - p0.pos[2])).toBeGreaterThan(0.02);
});
