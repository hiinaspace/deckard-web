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

test('a downloaded card image fills its texture exactly (no leftover canvas scale)', async ({ page }) => {
  await page.goto('/?test');
  await page.waitForFunction(() => '__deckard' in window);
  const url = await page.evaluate(() => {
    // Quadrants: red top-left, blue top-right, green bottom-right, white bottom-left.
    const c = document.createElement('canvas'); c.width = 672; c.height = 936;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, 672, 936);
    g.fillStyle = '#f00'; g.fillRect(0, 0, 336, 468);
    g.fillStyle = '#00f'; g.fillRect(336, 0, 336, 468);
    g.fillStyle = '#0f0'; g.fillRect(336, 468, 336, 468);
    return c.toDataURL('image/png');
  });
  const def = { key: 'q', name: 'Quad', layout: 'normal', faces: [{ name: 'Quad', img: url, imgLarge: url }] };
  await page.evaluate(([def]) => (window as any).__deckard.spawnDeck([def], ['q'], 0, true), [def] as const);
  const px = (large: boolean, u: number, v: number) => page.evaluate(([l, u, v]) => (window as any).__deckard.facePixel('q', 0, l, u, v), [large, u, v] as const);
  await expect.poll(() => px(false, 0.25, 0.25)).toEqual([255, 0, 0]);
  for (const large of [false, true]) {
    await expect.poll(() => px(large, 0.25, 0.25)).toEqual([255, 0, 0]);
    expect(await px(large, 0.75, 0.25)).toEqual([0, 0, 255]);
    expect(await px(large, 0.75, 0.75)).toEqual([0, 255, 0]);
    expect(await px(large, 0.98, 0.98)).toEqual([0, 255, 0]);
    expect(await px(large, 0.25, 0.75)).toEqual([255, 255, 255]);
  }
});

test('card shaders compile without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', m => { if ((m.type() === 'error' && !m.text().startsWith('Failed to load resource')) || /Shader Error|WebGLProgram/.test(m.text())) errors.push(m.text()); });
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  await page.evaluate(() => (window as any).__deckard.loadFixture());
  await page.evaluate(() => (window as any).__deckard.frames(10));
  expect(errors).toEqual([]);
});
