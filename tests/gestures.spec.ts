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
    hand: (n: 'left' | 'right', s: { tip?: V3; trigger?: boolean; grip?: boolean; roll?: number; gripPitch?: number }) =>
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
  expect(held(s, 'right')?.faceUp).toBe(true);
  await t.hand('right', { tip: [0, 0.01, 0.12] });
  await t.frames(50);
  await t.hand('right', { trigger: false });
  s = await t.frames(3);
  const card = s.decklets.find(d => d.n === 1)!;
  expect(card.tabled).toBe(true);
  expect(card.faceUp).toBe(true);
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

test('turning the card face-down before setting it down places it face-down', async ({ page }) => {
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
  expect(card.faceUp).toBe(false);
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
  // Below the spread's bottom edge, 5 cm clear of any card.
  const c = await t.cellPos(pile(s).id, 0);
  await t.hand('left', { tip: [c[0], c[1] - 0.088 / 2 - 0.05, c[2]] });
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
  await t.hand('right', { tip: [0.225, 0.01, 0.04], gripPitch: 90 });
  await t.frames(40);
  await t.hand('right', { trigger: true, gripPitch: 90 }); await t.frames(4);
  await t.hand('right', { tip: [0.1, 0.25, 0.25], gripPitch: 90 });
  await t.frames(60);
  // Card normal (local +Z) should point back toward the head, card up (local +Y) roughly up.
  const r = await page.evaluate(() => (window as any).__deckard.heldAxes('right'));
  expect(r.normal[2]).toBeGreaterThan(0.5);
  expect(r.normal[1]).toBeGreaterThan(0.2); // tipped up toward the eyes, not face-down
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

test('a drawn card tilts about 40° toward you as it lifts, rather than snapping to face you', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: LIB }); await t.frames(40);
  await t.hand('right', { trigger: true }); await t.frames(5);
  let r = await page.evaluate(() => (window as any).__deckard.heldAxes('right'));
  expect(r.normal[1]).toBeGreaterThan(0.99); // still flat on the deck, front up
  // Far side of the table: the head is ~65° from straight up, so a 40° tilt doesn't latch face-on.
  await t.hand('right', { tip: [LIB[0], 0.05, -0.4] }); await t.frames(60);
  r = await page.evaluate(() => (window as any).__deckard.heldAxes('right'));
  const tilt = Math.acos(Math.min(1, r.normal[1])) * 180 / Math.PI;
  expect(tilt).toBeGreaterThan(30);
  expect(tilt).toBeLessThan(50);
  expect(r.normal[2]).toBeGreaterThan(0.4); // toward the player (+Z, where the head is)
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
