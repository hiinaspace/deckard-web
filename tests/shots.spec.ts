import { test } from '@playwright/test';

// Not a check: renders a few scripted scenes to shots/ for a human look. Run with SHOTS=1.
test.skip(!(globalThis as any).process?.env.SHOTS, 'set SHOTS=1 to render screenshots');
test.use({ viewport: { width: 1280, height: 800 } });

type V3 = [number, number, number];

test('scenes', async ({ page }) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  const hand = (n: string, s: object) => d('hand', n, s);
  const frames = (k: number) => d('frames', k);
  await d('loadFixture');
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  await hand('left', { tip: [-0.35, 0.08, 0.2] as V3 });
  await hand('right', { tip: [0.225, 0.01, 0.04] as V3 });
  await frames(60);
  await page.screenshot({ path: 'shots/1-table-hover-library.png' });
  await hand('right', { trigger: true }); await frames(4);
  await hand('right', { tip: [0.02, 0.18, 0.18] as V3 }); await frames(60);
  await page.screenshot({ path: 'shots/2-drawn-card.png' });
  await hand('right', { tip: [0, 0.01, 0.1] as V3 }); await frames(40);
  await hand('right', { trigger: false }); await frames(5);
  await hand('right', { tip: [-0.2, 0.01, 0.04] as V3 });
  await hand('left', { tip: [-0.25, 0.01, 0.04] as V3 });
  await frames(40);
  await page.screenshot({ path: 'shots/3-preview-pile.png' });
  await hand('right', { grip: true }); await frames(3);
  await hand('left', { grip: true }); await frames(3);
  await hand('left', { tip: [-0.38, 0.2, 0.12] as V3 });
  await hand('right', { tip: [0.04, 0.2, 0.12] as V3 });
  await frames(60);
  await page.screenshot({ path: 'shots/4-spread-grid.png' });
  await d('debug', true);
  await hand('left', { tip: [-0.3, 0.2, 0.12] as V3 });
  await frames(30);
  await page.screenshot({ path: 'shots/5-debug.png' });
  await d('debug', false);
  await hand('left', { grip: false }); await hand('right', { grip: false }); await frames(5);
  await hand('left', { tip: [-0.12, 0.12, 0.22] as V3, menu: true }); await frames(2);
  await hand('left', { menu: false }); await frames(40);
  const plus = await d('menuButton', 'Card +') as V3;
  await hand('right', { tip: [plus[0], plus[1], plus[2] + 0.01] as V3 }); await frames(40);
  await page.screenshot({ path: 'shots/6-menu.png' });
});

test('hand fan', async ({ page }) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  const hand = (n: string, s: object) => d('hand', n, s);
  const frames = (k: number) => d('frames', k);
  await d('loadFixture');
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  // A hand fan: the left hand holds a drawn card up; the right draws more and drops them on it.
  const lib = await page.evaluate(() => (window as any).__deckard.summary().decklets.find((x: { n: number }) => x.n > 20).pos) as V3;
  const LIB = [lib[0], 0.01, lib[2]] as V3;
  await hand('left', { tip: LIB }); await frames(30);
  await hand('left', { trigger: true }); await frames(4);
  await hand('left', { tip: [-0.08, 0.22, 0.12] as V3 }); await hand('right', { tip: [0.25, 0.15, 0.2] as V3 }); await frames(40);
  for (let i = 0; i < 4; i++) {
    await hand('right', { tip: LIB }); await frames(30);
    await hand('right', { trigger: true }); await frames(4);
    await hand('right', { tip: [-0.06, 0.22, 0.12] as V3 }); await frames(40);
    await hand('right', { trigger: false }); await frames(10);
  }
  await hand('right', { tip: [0.25, 0.1, 0.25] as V3 }); await frames(40);
  await page.screenshot({ path: 'shots/7-hand-fan.png' });
});

test('items', async ({ page }) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  const hand = (n: string, s: object) => d('hand', n, s);
  const frames = (k: number) => d('frames', k);
  await d('loadFixture'); await d('kit');
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  const BAG = { counter: [0.405, 0.03, -0.1], dice: [0.405, 0.03, -0.015], note: [0.405, 0.03, 0.07] };
  // Three dice thrown onto the mat.
  for (let i = 0; i < 3; i++) {
    await hand('right', { tip: BAG.dice }); await frames(30);
    await hand('right', { trigger: true }); await frames(5);
    await hand('right', { tip: [0.2, 0.08, 0.15] }); await frames(30);
    await hand('right', { tip: [0.2, 0.01, 0.15] }); await frames(30);
    await hand('right', { trigger: false }); await frames(5);
  }
  await page.waitForFunction(() => (window as any).__deckard.physics(), null, { timeout: 15_000 });
  await hand('right', { tip: [0.2, 0.03, 0.15] }); await frames(30);
  await hand('right', { grip: true }); await frames(5);
  await hand('right', { tip: [0.2, 0.25, 0.25] }); await frames(40);
  for (let i = 1; i <= 6; i++) { await hand('right', { tip: [0.2 - i * 0.01, 0.25, 0.25 - i * 0.025] }); await frames(1); }
  await hand('right', { grip: false }); await frames(14);
  await page.screenshot({ path: 'shots/8-dice-flight.png' });
  await hand('right', { tip: [0.4, 0.3, 0.3] }); await frames(260);
  await page.screenshot({ path: 'shots/8b-dice-rest.png' });
  // A note from the bag, drawn on, held up; the right hand then adjusts the life counter.
  await hand('left', { tip: BAG.note }); await hand('right', { tip: [0.3, 0.3, 0.3] }); await frames(30);
  await hand('left', { trigger: true }); await frames(5);
  await hand('left', { tip: [-0.08, 0.2, 0.15] }); await frames(60);
  const note = (await d('items') as any[]).find(i => i.kind === 'note');
  const ax = await page.evaluate(id => (window as any).__deckard.axes(id), note.id) as { x: number[]; y: number[]; z: number[] };
  const at = (u: number, v: number) => [0, 1, 2].map(k => note.pos[k] + ax.x[k] * u + ax.y[k] * v + ax.z[k] * 0.003);
  // Draw a smiley-ish squiggle.
  const strokes = [[[-0.015, 0.015], [-0.015, 0.005]], [[0.015, 0.015], [0.015, 0.005]], [[-0.022, -0.012], [-0.012, -0.022], [0, -0.025], [0.012, -0.022], [0.022, -0.012]]];
  for (const st of strokes) {
    await hand('right', { tip: at(st[0][0], st[0][1]) }); await frames(25);
    await hand('right', { trigger: true }); await frames(2);
    for (const [u, v] of st.slice(1)) { await hand('right', { tip: at(u, v) }); await frames(6); }
    await hand('right', { trigger: false }); await frames(2);
  }
  await hand('right', { tip: [0.3, 0.3, 0.3] }); await frames(30);
  await page.screenshot({ path: 'shots/9-note-and-kit.png' });
});

test('mirror match', async ({ page }) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  const hand = (n: string, s: object) => d('hand', n, s);
  const frames = (k: number) => d('frames', k);
  await d('loadFixture'); await d('kit');
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  await d('mirror', 0);
  for (let i = 0; i < 4; i++) await frames(2);
  // Draw a card and hold it up; the clone across the table does the same with its copy.
  await hand('left', { tip: [-0.3, 0.12, 0.2] });
  await hand('right', { tip: [0.225, 0.03, 0.04] }); for (let i = 0; i < 5; i++) await frames(8);
  await hand('right', { trigger: true }); await frames(5); await frames(5);
  await hand('right', { tip: [0.12, 0.2, 0.12], pitch: 30 }); for (let i = 0; i < 10; i++) await frames(8);
  await d('head', [0, 0.5, 0.95]); await frames(2);
  await page.screenshot({ path: 'shots/10-mirror-match.png' });
});

test('hanafuda', async ({ page }) => {
  await page.goto('/?test');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  const keys = (await d('openPack', 'packs/hanafuda/pack.json') as { keys: string[] }).keys.slice().sort();
  // Eight face-up between the players, spread in a row (the koi-koi field), from the same art.
  const field = keys.filter((_, i) => i % 6 === 0);
  const r = await d('dispatch', { t: 'spawn', defs: [], deck: field, faceUp: true, pos: [0, 0.0002, -0.12], quat: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], tabled: true }) as { created?: string };
  await d('dispatch', { t: 'setLayout', d: r.created, layout: { kind: 'grid', w: 0.62, h: 0.1 } });
  await page.waitForFunction(() => { const l = (window as any).__deckard.loads(); return l.started > 0 && l.done === l.started; }, null, { timeout: 20_000 });
  await d('hand', 'right', { tip: [0.45, 0.3, 0.4] });
  await d('hand', 'left', { tip: [-0.45, 0.3, 0.4] });
  for (let i = 0; i < 10; i++) await d('frames', 8);
  await page.screenshot({ path: 'shots/11-hanafuda.png' });
  await d('hand', 'right', { tip: [0.08, 0.02, -0.12] });
  for (let i = 0; i < 10; i++) await d('frames', 8);
  await page.screenshot({ path: 'shots/11b-hanafuda-preview.png' });
});

test('checkers', async ({ page }) => {
  await page.goto('/?test');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  await d('openPack', 'packs/sampler/pack.json');
  // A knocked-over pawn (its second rest: lying on its side), and red men on the board.
  const T = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  await d('dispatch', { t: 'spawnPieces', def: await d('pieceDef', 'sampler:pawn'), n: 1, rest: 1, pos: [0.2, 0.0002, 0.03], quat: T, tabled: true });
  const red = await d('pieceDef', 'sampler:red'), black = await d('pieceDef', 'sampler:black');
  for (const [c, r] of [[1, 0], [3, 0], [5, 0], [2, 1], [6, 1]]) await d('dispatch', { t: 'spawnPieces', def: red, n: 1, pos: [-0.14 + c * 0.04, 0.0122, -0.18 + 0.14 - r * 0.04], quat: T, tabled: true });
  for (const [c, r] of [[0, 7], [2, 7], [4, 6], [7, 6]]) await d('dispatch', { t: 'spawnPieces', def: black, n: 1, rest: c === 4 ? 1 : 0, pos: [-0.14 + c * 0.04, 0.0122, -0.18 + 0.14 - r * 0.04], quat: T, tabled: true });
  await d('hand', 'right', { tip: [0.45, 0.3, 0.4] });
  await d('hand', 'left', { tip: [-0.45, 0.3, 0.4] });
  for (let i = 0; i < 10; i++) await d('frames', 8);
  await page.screenshot({ path: 'shots/12-checkers.png' });
});
