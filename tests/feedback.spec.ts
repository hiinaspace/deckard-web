import { expect, test } from '@playwright/test';

type V3 = [number, number, number];

test('drawing and setting down a card makes sounds; the card settles onto the table', async ({ page }) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  await d('loadFixture');
  await d('hand', 'right', { tip: [0.225, 0.01, 0.04] as V3 }); await d('frames', 30);
  await d('hand', 'right', { trigger: true }); await d('frames', 4);
  expect(await d('sounds')).toContain('draw');
  // Let go just above the table: close enough to set it down.
  await d('hand', 'right', { tip: [0, 0.03, 0.12] as V3 }); await d('frames', 40);
  await d('hand', 'right', { trigger: false });
  const s = await d('frames', 1) as { decklets: { id: string; n: number; pos: V3 }[] };
  const card = s.decklets.find(x => x.n === 1)!;
  expect(await d('sounds')).toContain('place');
  // The state pose is already on the table; the drawn card is still on its way down.
  const shown0 = await d('shownPos', card.id) as V3;
  expect(shown0[1] - card.pos[1]).toBeGreaterThan(0.015);
  await d('frames', 40);
  const shown1 = await d('shownPos', card.id) as V3;
  expect(Math.abs(shown1[1] - card.pos[1])).toBeLessThan(0.001);
});

test('every sound plays in a running audio context without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  await page.mouse.click(640, 400); // a user gesture unlocks audio
  const states: string[] = [];
  for (const k of ['draw', 'place', 'merge', 'tap', 'flip', 'shuffle', 'spread', 'collapse', 'refuse', 'click']) {
    states.push(await page.evaluate(k => (window as any).__deckard.playSound(k), k));
  }
  await page.waitForTimeout(1200);
  expect(states.at(-1)).toBe('running');
  expect(errors).toEqual([]);
});
