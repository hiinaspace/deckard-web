import { expect, test, type Page } from '@playwright/test';

type V3 = [number, number, number];
interface Item { id: string; kind: string; bag?: string; counter?: number; dice?: number[]; strokes?: number; w?: number; h?: number; pos: V3; tabled: boolean; heldBy: string | null }

// Bags sit right of the mat (counter, dice, note from far to near); the life counter is left.
const BAG = { counter: [0.405, 0.03, -0.1] as V3, dice: [0.405, 0.03, -0.015] as V3, note: [0.405, 0.03, 0.07] as V3 };

async function boot(page: Page) {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  await d('loadFixture');
  await d('kit');
  return {
    d,
    hand: (n: 'left' | 'right', s: { tip?: V3; trigger?: boolean; grip?: boolean; pitch?: number; yaw?: number }) => d('hand', n, s),
    frames: (k: number) => d('frames', k),
    items: () => d('items') as Promise<Item[]>,
  };
}

test('the kit: three bags and a life counter at 20', async ({ page }) => {
  const t = await boot(page);
  const items = await t.items();
  expect(items.filter(i => i.kind === 'bag').map(i => i.bag).sort()).toEqual(['counter', 'dice', 'note']);
  expect(items.find(i => i.kind === 'counter')?.counter).toBe(20);
});

test('trigger on a bag hands you one; dropping it back on the bag removes it', async ({ page }) => {
  const t = await boot(page);
  await t.hand('right', { tip: BAG.dice }); await t.frames(30);
  await t.hand('right', { trigger: true }); await t.frames(5);
  let held = (await t.items()).find(i => i.heldBy === 'right');
  expect(held?.kind).toBe('dice');
  expect(held?.dice?.length).toBe(1);
  await t.hand('right', { tip: [0.3, 0.12, 0.1] }); await t.frames(30);
  await t.hand('right', { tip: BAG.dice }); await t.frames(30);
  await t.hand('right', { trigger: false }); await t.frames(5);
  expect((await t.items()).filter(i => i.kind === 'dice')).toHaveLength(0);
});

test('hold a counter, pull the other trigger and raise that hand: +1 per 2 cm', async ({ page }) => {
  const t = await boot(page);
  await t.hand('left', { tip: BAG.counter }); await t.hand('right', { tip: [0.1, 0.2, 0.2] }); await t.frames(30);
  await t.hand('left', { trigger: true }); await t.frames(5);
  await t.hand('left', { tip: [0.2, 0.2, 0.15] }); await t.frames(30);
  const id = (await t.items()).find(i => i.heldBy === 'left' && i.kind === 'counter')!.id;
  await t.hand('right', { trigger: true }); await t.frames(5);
  for (const y of [0.21, 0.23, 0.25, 0.27]) { await t.hand('right', { tip: [0.1, y, 0.2] }); await t.frames(20); }
  expect((await t.items()).find(i => i.id === id)?.counter).toBe(1 + 3);
  await t.hand('right', { tip: [0.1, 0.15, 0.2] }); await t.frames(40);
  expect((await t.items()).find(i => i.id === id)?.counter).toBe(1 - 2);
  await t.hand('right', { trigger: false }); await t.frames(5);
  // Released: further movement does nothing, and the trigger drew nothing.
  await t.hand('right', { tip: [0.1, 0.3, 0.2] }); await t.frames(30);
  expect((await t.items()).find(i => i.id === id)?.counter).toBe(-1);
});

test('dice: merge two, pluck one back out, throw them onto the mat', async ({ page }) => {
  const t = await boot(page);
  const take = async (to: V3) => {
    await t.hand('right', { tip: BAG.dice }); await t.frames(30);
    await t.hand('right', { trigger: true }); await t.frames(5);
    await t.hand('right', { tip: [to[0], 0.08, to[2]] }); await t.frames(30);
    await t.hand('right', { tip: to }); await t.frames(30);
    await t.hand('right', { trigger: false }); await t.frames(5);
  };
  await take([0.15, 0.01, 0.1]);
  await take([0.15, 0.01, 0.1]); // dropped onto the first: merged
  let dice = (await t.items()).filter(i => i.kind === 'dice');
  expect(dice).toHaveLength(1);
  expect(dice[0].dice).toHaveLength(2);
  // Pluck one out with an empty hand.
  await t.hand('left', { tip: [0.15, 0.03, 0.1] }); await t.frames(30);
  await t.hand('left', { trigger: true }); await t.frames(5);
  dice = (await t.items()).filter(i => i.kind === 'dice');
  expect(dice).toHaveLength(2);
  expect(dice.find(i => i.heldBy === 'left')?.dice).toHaveLength(1);
  await t.hand('left', { trigger: false }); await t.frames(5);
  // Throw: grip the pair, lift, swing toward the far side and let go mid-swing.
  await page.waitForFunction(() => (window as any).__deckard.physics(), null, { timeout: 15_000 });
  const pair = dice.find(i => i.heldBy !== 'left')!;
  await t.hand('right', { tip: [pair.pos[0], 0.03, pair.pos[2]] }); await t.frames(30);
  await t.hand('right', { grip: true }); await t.frames(5);
  await t.hand('right', { tip: [0.15, 0.25, 0.25] }); await t.frames(40);
  for (let i = 1; i <= 6; i++) { await t.hand('right', { tip: [0.15, 0.25, 0.25 - i * 0.025] }); await t.frames(1); }
  await t.hand('right', { grip: false }); await t.frames(1);
  const thrown = (await t.items()).find(i => i.id === pair.id)!;
  expect(thrown.tabled).toBe(true);
  // Simulated: it came to rest on the table (1.2 × 1.16 m about z -0.18), beyond where it left the hand.
  expect(Math.abs(thrown.pos[0])).toBeLessThan(0.6);
  expect(Math.abs(thrown.pos[2] + 0.18)).toBeLessThan(0.58);
  expect(thrown.pos[2]).toBeLessThan(0.25);
  expect(thrown.dice!.every(v => v >= 1 && v <= 6)).toBe(true);
  const ev = await page.evaluate(() => (window as any).__deckard.xr().events) as string[];
  expect(ev.some(e => e.startsWith('dice thrown (physics)'))).toBe(true);
  await t.frames(60); // let the flight finish without errors
});

test('notecard: draw on it with the other hand; grip it with both to resize', async ({ page }) => {
  const t = await boot(page);
  await t.hand('left', { tip: BAG.note }); await t.hand('right', { tip: [0.1, 0.3, 0.3] }); await t.frames(30);
  await t.hand('left', { trigger: true }); await t.frames(5);
  await t.hand('left', { tip: [0.0, 0.25, 0.1] }); await t.frames(40);
  const note = (await t.items()).find(i => i.kind === 'note' && i.heldBy === 'left')!;
  expect(note).toBeTruthy();
  // The note faces the head; put the right fingertip on its surface and draw a short line.
  const p = note.pos;
  await t.hand('right', { tip: [p[0] - 0.015, p[1], p[2] + 0.003] }); await t.frames(30);
  await t.hand('right', { trigger: true }); await t.frames(3);
  for (let i = 1; i <= 6; i++) { await t.hand('right', { tip: [p[0] - 0.015 + i * 0.005, p[1] + i * 0.002, p[2] + 0.003] }); await t.frames(4); }
  const live = await t.d('stroke') as { pts: number[] } | null;
  expect(live?.pts.length).toBeGreaterThan(4);
  await t.hand('right', { trigger: false }); await t.frames(3);
  let n = (await t.items()).find(i => i.id === note.id)!;
  expect(n.strokes).toBe(1);
  expect(n.heldBy).toBe('left'); // the drawing hand didn't take it
  // Resize: left switches to grip, right grips it too, pull apart.
  await t.hand('left', { grip: true }); await t.frames(3);
  await t.hand('right', { tip: [p[0] + 0.03, p[1], p[2] + 0.005] }); await t.frames(30);
  await t.hand('right', { grip: true }); await t.frames(3);
  // Pull apart along the note's own axes (it faces the head from where it left the bag).
  const ax = await page.evaluate(id => (window as any).__deckard.axes(id), note.id) as { x: V3; y: V3 };
  const at = (u: number, v: number): V3 => [0, 1, 2].map(k => p[k] + ax.x[k] * u + ax.y[k] * v) as V3;
  await t.hand('left', { tip: at(-0.12, 0.03) });
  await t.hand('right', { tip: at(0.12, -0.05) });
  await t.frames(40);
  await t.hand('right', { grip: false }); await t.frames(3);
  n = (await t.items()).find(i => i.id === note.id)!;
  expect(n.w!).toBeGreaterThan(0.2);
  expect(n.h!).toBeGreaterThan(0.05);
  expect(n.strokes).toBe(1);
});

// Local +Y (a label's top edge) of a tabled item, in table space.
function topEdge(q: number[]) {
  const [x, y, z, w] = q;
  return [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
}

test('kit items lie square to the table; a bag can be gripped, moved and set down square', async ({ page }) => {
  const t = await boot(page);
  const square = (q: number[]) => { const e = topEdge(q); return Math.max(Math.abs(e[0]), Math.abs(e[2])); };
  for (const it of await t.items()) expect(topEdge((it as any).quat)[2]).toBeCloseTo(-1, 3); // reads from seat 0
  const bag = (await t.items()).find(i => i.bag === 'dice')!;
  await t.hand('right', { tip: BAG.dice }); await t.frames(30);
  await t.hand('right', { grip: true }); await t.frames(5);
  expect((await t.items()).find(i => i.id === bag.id)?.heldBy).toBe('right');
  await t.hand('right', { tip: [0.42, 0.1, 0.25], yaw: 20 }); await t.frames(30);
  await t.hand('right', { tip: [0.42, 0.02, 0.25], yaw: 20 }); await t.frames(30);
  await t.hand('right', { grip: false }); await t.frames(5);
  const moved = (await t.items()).find(i => i.id === bag.id)!;
  expect(moved.tabled).toBe(true);
  expect(moved.pos[2]).toBeGreaterThan(0.2);
  expect(square((moved as any).quat)).toBeCloseTo(1, 3);
});

test('a note held in one hand stays still while the other hand draws on it', async ({ page }) => {
  const t = await boot(page);
  await t.hand('left', { tip: BAG.note }); await t.frames(30);
  await t.hand('left', { trigger: true }); await t.frames(5);
  await t.hand('left', { tip: [0, 0.2, 0.15] }); await t.frames(60);
  const note = (await t.items()).find(i => i.heldBy === 'left')!;
  const c = { ...(await page.evaluate(id => (window as any).__deckard.axes(id), note.id) as { x: V3; y: V3; z: V3 }), pos: note.pos };
  // Right fingertip on the note's face, trigger down: drawing.
  const at = (u: number, v: number, off = 0.002) => [0, 1, 2].map(k => c.pos[k] + c.x[k] * u + c.y[k] * v + c.z[k] * off) as V3;
  await t.hand('right', { tip: at(-0.01, 0) }); await t.frames(30);
  await t.hand('right', { trigger: true }); await t.frames(3);
  const p0 = (await t.items()).find(i => i.id === note.id)!.pos;
  // The holding hand wobbles 1 cm; the note must not follow while the stroke is live.
  await t.hand('left', { tip: [0.01, 0.205, 0.15] });
  await t.hand('right', { tip: at(0.01, 0.005) }); await t.frames(20);
  const p1 = (await t.items()).find(i => i.id === note.id)!.pos;
  expect(Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])).toBeLessThan(1e-6);
  await t.hand('right', { trigger: false }); await t.frames(60);
  const p2 = (await t.items()).find(i => i.id === note.id)!;
  expect(p2.strokes).toBe(1);
  expect(Math.hypot(p2.pos[0] - p0[0], p2.pos[1] - p0[1], p2.pos[2] - p0[2])).toBeGreaterThan(0.005); // back in the hand
});

test('physics dice: the replayed flight ends exactly where the roll says they rest', async ({ page }) => {
  await boot(page);
  await page.waitForFunction(() => (window as any).__deckard.physics(), null, { timeout: 15_000 });
  const m = await page.evaluate(() => (window as any).__deckard.restMismatch()) as { maxM: number; maxDeg: number };
  expect(m.maxM).toBeLessThan(0.002);
  expect(m.maxDeg).toBeLessThan(3);
});
