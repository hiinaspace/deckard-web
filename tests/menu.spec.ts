import { expect, test, type Page } from '@playwright/test';

type V3 = [number, number, number];

async function boot(page: Page) {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  await page.evaluate(() => (window as any).__deckard.loadFixture());
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  return {
    d,
    hand: (n: 'left' | 'right', s: { tip?: V3; trigger?: boolean; grip?: boolean; menu?: boolean }) => d('hand', n, s),
    frames: (k: number) => d('frames', k) as Promise<{ ops: string[]; decklets: { n: number }[]; hands: Record<string, { held: string | null }> }>,
    menu: () => d('menu') as Promise<{ open: boolean; by: string | null; settings: { sound: boolean }; sizes: { card: number } }>,
    button: (p: string) => d('menuButton', p) as Promise<V3>,
  };
}

test('menu button opens the menu over that hand; the other hand presses a button', async ({ page }) => {
  const t = await boot(page);
  await t.hand('left', { tip: [-0.3, 0.1, 0.2] });
  await t.hand('right', { tip: [0.3, 0.1, 0.2] });
  await t.frames(20);
  await t.hand('left', { menu: true }); await t.frames(2);
  await t.hand('left', { menu: false }); await t.frames(30);
  expect(await t.menu()).toMatchObject({ open: true, by: 'left' });
  const before = (await t.menu()).sizes.card;
  const opsBefore = (await t.frames(1)).ops.length;
  const plus = await t.button('Card +');
  await t.hand('right', { tip: plus }); await t.frames(30);
  await t.hand('right', { trigger: true }); await t.frames(3);
  await t.hand('right', { trigger: false }); await t.frames(3);
  expect((await t.menu()).sizes.card).toBeCloseTo(before + 0.1, 5);
  // The press went to the menu, not the table.
  const s = await t.frames(1);
  expect(s.ops.length).toBe(opsBefore);
  expect(s.hands.right.held).toBeNull();
  // The anchor hand's own button closes it again.
  await t.hand('left', { menu: true }); await t.frames(2);
  await t.hand('left', { menu: false }); await t.frames(2);
  expect((await t.menu()).open).toBe(false);
});

test('a trigger press that starts off the menu does not activate a button it slides onto', async ({ page }) => {
  const t = await boot(page);
  await t.hand('left', { tip: [-0.3, 0.1, 0.2] });
  await t.hand('right', { tip: [0.3, 0.1, 0.2] });
  await t.frames(20);
  await t.hand('left', { menu: true }); await t.frames(2);
  await t.hand('left', { menu: false }); await t.frames(30);
  const sound = await t.button('Sound');
  await t.hand('right', { trigger: true }); await t.frames(3);
  await t.hand('right', { tip: sound }); await t.frames(30);
  await t.hand('right', { trigger: false }); await t.frames(3);
  expect((await t.menu()).settings.sound).toBe(true);
  await t.hand('right', { trigger: true }); await t.frames(3);
  await t.hand('right', { trigger: false }); await t.frames(3);
  expect((await t.menu()).settings.sound).toBe(false);
});

test('desktop menu lies on the table; clear needs a second press', async ({ page }) => {
  const t = await boot(page);
  await t.d('menuKey');
  await t.frames(2);
  expect(await t.menu()).toMatchObject({ open: true, by: 'table' });
  const clear = await t.button('Clear table');
  const press = async () => {
    await t.hand('right', { tip: clear }); await t.frames(20);
    await t.hand('right', { trigger: true }); await t.frames(3);
    await t.hand('right', { trigger: false }); await t.frames(3);
  };
  await press();
  expect((await t.frames(1)).decklets.length).toBe(2);
  expect(await t.button('Press again')).not.toBeNull();
  await press();
  expect((await t.frames(1)).decklets.length).toBe(0);
});

test('Sharpness cycles the card mip bias live', async ({ page }) => {
  const t = await boot(page);
  expect(await t.d('cardBias')).toBe(-1);
  await t.d('menuKey'); await t.frames(2);
  const b = await t.button('Sharpness');
  await t.hand('right', { tip: b }); await t.frames(20);
  await t.hand('right', { trigger: true }); await t.frames(3);
  await t.hand('right', { trigger: false }); await t.frames(3);
  expect(await t.d('cardBias')).toBe(-1.5);
  expect(await t.button('Sharpness 1.5')).not.toBeNull();
});
