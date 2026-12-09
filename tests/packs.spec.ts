import { expect, test, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

const boot = async (page: Page, q = '?test&offline') => {
  await page.goto(`/${q}`);
  await page.waitForFunction(() => '__deckard' in window);
};
const d = (page: Page, fn: string, ...a: unknown[]) =>
  page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
const T = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const decklet = (page: Page, id: string) => page.evaluate(id => (window as any).__deckard.decklet(id), id);

test('hanafuda pack: 48 narrow cards that keep their size when drawn and never merge with Magic-sized ones', async ({ page }) => {
  await boot(page);
  const pack = await d(page, 'openPack', 'packs/hanafuda/pack.json') as { keys: string[] };
  expect(pack.keys).toHaveLength(48);
  expect(new Set(pack.keys).size).toBe(48);
  const h = await d(page, 'dispatch', { t: 'spawn', defs: [], deck: pack.keys.slice(0, 2), faceUp: true, pos: [0, 0, 0], quat: T, tabled: true }) as { created: string };
  const m = await d(page, 'dispatch', { t: 'spawn', defs: [{ key: 'm1', name: 'Magic card', layout: 'normal', faces: [{ name: 'Magic card' }] }], deck: ['m1'], faceUp: true, pos: [0.2, 0, 0], quat: T, tabled: true }) as { created: string };
  const drawn = await d(page, 'dispatch', { t: 'draw', from: h.created, at: 'top' }) as { created: string };
  expect((await decklet(page, drawn.created)).size[0]).toBeCloseTo(0.0537, 4);
  expect(await d(page, 'dispatch', { t: 'merge', src: drawn.created, dst: m.created, at: 'top' })).toMatchObject({ ok: false, why: 'cards of another size' });
  expect(await d(page, 'dispatch', { t: 'merge', src: drawn.created, dst: h.created, at: 'top' })).toMatchObject({ ok: true });
});

test('sampler pack: glb and shape pieces are measured, grouped, split, merged and turned over', async ({ page }) => {
  await boot(page);
  const pack = await d(page, 'openPack', 'packs/sampler/pack.json') as { pieces: { key: string; foot: number; h: number; flip: number[]; count: number }[] };
  const by = Object.fromEntries(pack.pieces.map(p => [p.key.split(':')[1], p]));
  // The board mesh is 8 × 40 mm squares plus a 12 mm border; men are 30 × 7 mm discs.
  expect(by.board.foot).toBeCloseTo(0.344, 3);
  expect(by.board.h).toBeCloseTo(0.012, 3);
  expect(by.red.foot).toBeCloseTo(0.03, 3);
  expect(by.red.h).toBeCloseTo(0.007, 3);
  expect(by.red.flip).toEqual([1, 0]);
  expect(by.pawn.flip).toEqual([1, 0]);
  expect(by.pawn.h).toBeCloseTo(0.034, 3); // upright
  const groups = await page.evaluate(() => (window as any).__deckard.summary().decklets.filter((x: any) => x.kind === 'dice')) as { id: string }[];
  const all = await Promise.all(groups.map(g => decklet(page, g.id)));
  const ofKey = (k: string) => all.filter(x => x.piece?.key === `sampler:${k}`);
  expect(ofKey('board')).toHaveLength(1);
  expect(ofKey('red').map(x => x.dice.length).sort()).toEqual([4, 8]);
  expect(ofKey('black').map(x => x.dice.length).sort()).toEqual([4, 8]);
  const red = ofKey('red').find(x => x.dice.length === 8), black = ofKey('black')[0];

  // One man out of the group and back; men of another colour don't join it; pieces aren't rolled.
  const out = await d(page, 'dispatch', { t: 'moveDie', from: red.id, die: red.dice[0].id, pos: [0, 0.05, 0], quat: T }) as { ok: boolean; created: string };
  expect(out.ok).toBe(true);
  expect((await decklet(page, out.created)).piece.key).toBe('sampler:red');
  expect(await d(page, 'dispatch', { t: 'merge', src: out.created, dst: black.id, at: 'top' })).toMatchObject({ ok: false, why: 'different pieces' });
  expect(await d(page, 'dispatch', { t: 'merge', src: out.created, dst: red.id, at: 'top' })).toMatchObject({ ok: true });
  expect(await d(page, 'dispatch', { t: 'roll', d: red.id, pos: [0, 0, 0], quat: T })).toMatchObject({ ok: false });
  // Turned over, every man lands on its other face (rest 1: crowned side up for checkers).
  expect(await d(page, 'dispatch', { t: 'turnOver', d: red.id })).toMatchObject({ ok: true });
  expect((await decklet(page, red.id)).dice.map((x: any) => x.v)).toEqual(Array(8).fill(1));
});

test('a zipped pack loads its art from the zip and is marked local', async ({ page }) => {
  await boot(page, '?test');
  // A 2×3 PNG card face, solid red.
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 2; c.height = 3;
    const g = c.getContext('2d')!; g.fillStyle = '#f00'; g.fillRect(0, 0, 2, 3);
    return c.toDataURL('image/png').split(',')[1];
  });
  const zip = zipSync({
    'mypack/pack.json': strToU8(JSON.stringify({
      format: 'deckard-pack/1', id: 'zt', name: 'Zip test', cardSize: [40, 60],
      cards: [{ id: 'a', name: 'Red A', img: 'a.png' }, { id: 'b', name: 'Red B', img: 'a.png' }],
      decks: [{ cards: { a: 3, b: 1 }, faceUp: true, shuffle: false }],
      pieces: [{ id: 'cube', name: 'Cube', shape: 'cube', size: [15, 15, 15], rests: ['+y', '-y', '+x', '-x', '+z', '-z'], count: 2 }],
    })),
    'mypack/a.png': unb64(png),
  });
  const r = await d(page, 'openPackZip', b64(zip)) as { local: boolean; keys: string[] };
  expect(r.local).toBe(true);
  expect(r.keys).toEqual(['zt:a', 'zt:a', 'zt:a', 'zt:b']);
  await page.waitForFunction(() => { const l = (window as any).__deckard.loads(); return l.started > 0 && l.done === l.started; });
  expect(await d(page, 'loads')).toMatchObject({ failed: 0 });
  const deck = (await page.evaluate(() => (window as any).__deckard.summary().decklets.filter((x: any) => !x.kind)))[0];
  expect((await decklet(page, deck.id)).size).toEqual([0.04, 0.06]);
});

test('a bad pack reports what is wrong', async ({ page }) => {
  await boot(page);
  const zip = zipSync({ 'pack.json': strToU8(JSON.stringify({ format: 'deckard-pack/1', id: 'bad', name: 'Bad', cards: [{ id: 'a', name: 'A' }], decks: [{ cards: ['nope'] }] })) });
  expect(await d(page, 'openPackZip', b64(zip))).toBeNull();
  await expect(page.locator('#status')).toContainText('unknown card "nope"');
});

test('turning a group of pieces over relabels it without changing how any piece looks', async ({ page }) => {
  await boot(page);
  await d(page, 'openPack', 'packs/sampler/pack.json');
  const tilted = [0.3, 0.2, 0.1, 0.927];
  const turn = async (key: string, rest: number) => {
    const grp = await d(page, 'dispatch', { t: 'spawnPieces', def: await d(page, 'pieceDef', key), n: 2, rest, pos: [0.1, 0.25, 0], quat: tilted, tabled: false }) as { created: string };
    await d(page, 'frames', 1, 0); // dt 0: drawn at the decklet's pose, no settling
    const before = await d(page, 'pieceLooks', grp.created) as number[][];
    expect(await d(page, 'dispatch', { t: 'turnOver', d: grp.created })).toMatchObject({ ok: true });
    await d(page, 'frames', 1, 0);
    const after = await d(page, 'pieceLooks', grp.created) as number[][];
    return { rests: (await decklet(page, grp.created)).dice.map((x: any) => x.v), same: before.map((q, i) => Math.abs(q.reduce((a, v, k) => a + v * after[i][k], 0))) };
  };
  // A man rests on either face, so it always has a rest for how it looks.
  for (const rest of [0, 1]) {
    const r = await turn('sampler:red', rest);
    expect(r.rests).toEqual([1 - rest, 1 - rest]);
    r.same.forEach(dot => expect(dot).toBeGreaterThan(0.999));
  }
  // A pawn can't rest on its head: turned over upright, it lands on its side (its nearest rest).
  expect((await turn('sampler:pawn', 0)).rests).toEqual([1, 1]);
});

test('a Card Game Simulator game becomes the card source: its cards, images, back, size and decks', async ({ page }) => {
  // A made-up game served by the test: paged POST card list, an image path inside each card
  // (CGS's "list0.field" form), a back, a size in inches and one ready-made deck.
  const game = {
    name: 'Test Game', copyright: 'Nobody',
    allCardsUrl: 'https://cgs.test/api/cards', allCardsUrlPostBodyContent: '"pageSize":2',
    allCardsUrlPageIdentifier: ',"page":', allCardsUrlPageCountIdentifier: 'total', allCardsUrlPageCountDivisor: 2,
    cardDataIdentifier: 'items', cardIdIdentifier: 'guid',
    cardImageProperty: 'editions0.image',
    cardBackImageUrl: 'back.png', cardSize: { x: 2.5, y: 3.5 },
    deckUrls: [{ name: 'Starter', url: 'decks/starter.txt' }],
  };
  const pages: Record<number, unknown[]> = {
    1: [{ guid: 'g1', name: 'Goblin', editions: [{ image: '/img/g1.png' }] }, { guid: 'g2', name: 'Elf', editions: [{ image: '/img/g2.png' }] }],
    2: [{ guid: 'g3', name: 'Orc', editions: [{ image: '/img/g3.png' }] }],
  };
  const bodies: string[] = [];
  await page.route('https://cgs.test/**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/game/cgs.json') return route.fulfill({ json: game, headers: { 'access-control-allow-origin': '*' } });
    if (u.pathname === '/api/cards') {
      const body = route.request().postData() ?? '';
      bodies.push(body);
      const p = JSON.parse(body).page as number;
      return route.fulfill({ json: { total: 3, items: pages[p] ?? [] }, headers: { 'access-control-allow-origin': '*' } });
    }
    if (u.pathname === '/game/decks/starter.txt') return route.fulfill({ body: '### Test Game Deck: Starter\n3 Goblin\n2 elf\n1 Wizard\n', headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({ status: 404 });
  });
  await boot(page);
  const r = await d(page, 'openUrl', 'https://cgs.test/game/cgs.json') as { source: string; status: string };
  expect(r.source).toBe('cgs:test-game');
  expect(bodies).toEqual(['{"pageSize":2,"page":1}', '{"pageSize":2,"page":2}']);
  expect(r.status).toContain('Loaded 5 Test Game cards; not found: Wizard');
  expect(r.status).toContain('© Nobody');
  const cards = await d(page, 'cgsCards', 'https://cgs.test/game/cgs.json') as any[];
  expect(cards[0]).toMatchObject({ key: 'cgs:test-game:g1', name: 'Goblin', back: 'https://cgs.test/game/back.png', faces: [{ img: 'https://cgs.test/img/g1.png' }] });
  expect(cards[0].size[0]).toBeCloseTo(0.0635, 4);
  // The deck is on the table at the game's card size.
  const deck = (await page.evaluate(() => (window as any).__deckard.summary().decklets.filter((x: any) => !x.kind)))[0];
  expect(deck.n).toBe(5);
  expect((await decklet(page, deck.id)).size[1]).toBeCloseTo(0.0889, 4);
  expect(await page.locator('#deck').inputValue()).toContain('3 Goblin');
});
