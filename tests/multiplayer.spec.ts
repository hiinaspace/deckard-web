import { expect, test, type Page } from '@playwright/test';

type V3 = [number, number, number];
interface Net { role: string | null; seat: number; peers: number[]; avatars: number[]; unconfirmed: number; remoteHeld: Record<string, string[]>; owners: Record<string, number>; mirrorHeld: (string | null)[] | null }

const LIB: V3 = [0.225, 0.03, 0.04];

// Nothing here looks at pixels, and each tab redraws continuously. Drawn in software at the full
// viewport a frame takes ~0.3 s, and two tabs then overrun the 8 s WebRTC attempt timer in
// src/net/link.ts, which drops the connection and starts over every time.
test.use({ viewport: { width: 320, height: 200 } });

async function boot(page: Page, fixture = true) {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  if (fixture) await d('loadFixture');
  return {
    d,
    hand: (n: 'left' | 'right', s: { tip?: V3; trigger?: boolean; grip?: boolean }) => d('hand', n, s),
    frames: (k: number) => d('frames', k) as Promise<{ decklets: { id: string; n: number; tapped: boolean; tabled: boolean; pos: V3; heldBy: string | null }[] }>,
    net: () => d('net') as Promise<Net>,
  };
}

test('mirror match: the clone across the table gets copies of your decks and draws when you draw', async ({ page }) => {
  const t = await boot(page);
  await t.d('mirror', 0);
  for (let i = 0; i < 4; i++) await t.frames(2);
  let net = await t.net();
  expect(net.role).toBe('host');
  // Copies of the library (32) and the pile (8), owned by seat 2 (index 1), on the far side.
  const s0 = await t.frames(1);
  const theirs = s0.decklets.filter(x => net.owners[x.id] === 1);
  expect(theirs.map(x => x.n).sort((a, b) => a - b)).toEqual([8, 32]);
  expect(theirs.find(x => x.n === 32)!.pos[2]).toBeCloseTo(2 * -0.18 - 0.04, 2); // turned half round the table centre (z -0.18)
  expect(theirs.find(x => x.n === 32)!.pos[0]).toBeCloseTo(-0.225, 2);

  // Draw a card: the clone's right hand, turned half round, draws from its copy.
  await t.hand('right', { tip: LIB }); await t.hand('left', { tip: [-0.4, 0.3, 0.3] });
  for (let i = 0; i < 6; i++) await t.frames(8);
  await t.hand('right', { trigger: true }); await t.frames(5); await t.frames(5);
  await t.hand('right', { tip: [0.225, 0.2, 0.1] });
  for (let i = 0; i < 6; i++) await t.frames(8);
  net = await t.net();
  expect(net.avatars).toContain(1);
  const mine = net.mirrorHeld![1];
  expect(mine).toBeTruthy();
  expect(net.remoteHeld['1']).toContain(mine);
  const s = await t.frames(1);
  const clone = s.decklets.find(x => x.id === mine)!;
  expect(clone.n).toBe(1);
  expect(clone.tabled).toBe(false);
  // Drawn and held at the clone's hand: mirrored from mine, so near (-0.225, 0.2, -0.1).
  expect(clone.pos[0]).toBeLessThan(-0.1);
  expect(clone.pos[2]).toBeLessThan(0);
  expect(s.decklets.find(x => x.n === 32 && net.owners[x.id] === 1)).toBeUndefined(); // its library is 31 now
  expect(s.decklets.filter(x => x.n === 31)).toHaveLength(2);

  // Ownership: my drawn card won't go onto the clone's library.
  const myCard = s.decklets.find(x => x.heldBy === 'right')!.id;
  const theirLib = s.decklets.find(x => x.n === 31 && net.owners[x.id] === 1)!.id;
  const r = await t.d('dispatch', { t: 'merge', src: myCard, dst: theirLib, at: 'top' }) as { ok: boolean; why?: string };
  expect(r.ok).toBe(false);
  expect(r.why).toMatch(/another player/);
});

test('with lag, a guest predicts its own ops and they settle when the host confirms them', async ({ page }) => {
  const t = await boot(page);
  await t.d('mirror', 120);
  // Wait for the lagged messages themselves: a busy page delivers their timers late.
  const theirs = async () => {
    const s = await t.frames(1);
    const net = await t.net();
    return s.decklets.filter(x => net.owners[x.id] === 1).length;
  };
  await expect.poll(theirs).toBe(2);
  await t.hand('right', { tip: LIB }); await t.hand('left', { tip: [-0.4, 0.3, 0.3] }); await t.frames(40);
  await t.hand('right', { trigger: true }); await t.frames(5);
  await t.hand('right', { tip: [0.225, 0.2, 0.1] }); await t.frames(20);
  // The clone holds its card at once, before the host has seen the draw.
  const net = await t.net();
  expect(net.mirrorHeld![1]).toBeTruthy();
  await expect.poll(async () => {
    await t.frames(2);
    const n = await t.net();
    return n.remoteHeld['1']?.includes(n.mirrorHeld![1]!) ?? false;
  }).toBe(true);
});

test('two tabs share a table over a WebRTC data channel (same-browser room)', async ({ page, context }) => {
  const a = await boot(page);
  await a.d('localRoom', 'r-test', true);
  const pageB = await context.newPage();
  const b = await boot(pageB, false);
  await b.d('localRoom', 'r-test', false);
  await expect.poll(async () => (await b.net()).seat, { timeout: 40_000 }).toBe(1);
  const sa = await a.frames(1);
  const sb = await b.frames(1);
  expect(sb.decklets.map(x => x.id).sort()).toEqual(sa.decklets.map(x => x.id).sort());
  // The guest taps the pile; the host's table shows it.
  const pile = sa.decklets.find(x => x.n === 8)!.id;
  expect((await b.d('dispatch', { t: 'tap', d: pile }) as { ok: boolean }).ok).toBe(true);
  await expect.poll(async () => (await a.frames(1)).decklets.find(x => x.id === pile)!.tapped, { timeout: 5000 }).toBe(true);
  await expect.poll(async () => (await b.net()).unconfirmed).toBe(0);
  // And the host's draw reaches the guest.
  await a.hand('right', { tip: LIB }); await a.frames(40);
  await a.hand('right', { trigger: true }); await a.frames(5);
  await a.hand('right', { tip: [0.225, 0.2, 0.1] }); await a.frames(30);
  const drawn = (await a.frames(1)).decklets.find(x => x.heldBy === 'right')!.id;
  await expect.poll(async () => (await b.frames(1)).decklets.some(x => x.id === drawn), { timeout: 5000 }).toBe(true);
  await a.frames(5);
  await expect.poll(async () => (await b.net()).avatars, { timeout: 5000 }).toContain(0);
});
