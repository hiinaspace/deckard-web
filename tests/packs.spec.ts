import { expect, test } from '@playwright/test';

const boot = async (page: import('@playwright/test').Page) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
};
const d = (page: import('@playwright/test').Page, fn: string, ...a: unknown[]) =>
  page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);

test('hanafuda: narrow cards keep their size when drawn, and never merge with Magic-sized ones', async ({ page }) => {
  await boot(page);
  await d(page, 'loadHanafuda');
  const T = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  const h = await d(page, 'dispatch', { t: 'spawn', defs: [], deck: (await d(page, 'hanafudaKeys') as string[]).slice(0, 2), faceUp: true, pos: [0, 0, 0], quat: T, tabled: true }) as { created: string };
  const m = await d(page, 'dispatch', { t: 'spawn', defs: [{ key: 'm1', name: 'Magic card', layout: 'normal', faces: [{ name: 'Magic card' }] }], deck: ['m1'], faceUp: true, pos: [0.2, 0, 0], quat: T, tabled: true }) as { created: string };
  const drawn = await d(page, 'dispatch', { t: 'draw', from: h.created, at: 'top' }) as { created: string };
  const size = await page.evaluate(id => (window as any).__deckard.decklet(id).size, drawn.created);
  expect(size[0]).toBeCloseTo(0.088 * 512 / 839, 5);
  expect(await d(page, 'dispatch', { t: 'merge', src: drawn.created, dst: m.created, at: 'top' })).toMatchObject({ ok: false, why: 'cards of another size' });
  expect(await d(page, 'dispatch', { t: 'merge', src: drawn.created, dst: h.created, at: 'top' })).toMatchObject({ ok: true });
});
