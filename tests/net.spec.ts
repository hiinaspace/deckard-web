import { expect, test } from '@playwright/test';

// Opt-in (NET=1): loads the sample deck from Scryfall for real, then reloads the page and checks
// the second load comes from this browser's caches. Not part of the default run: it needs the
// network and Scryfall's goodwill.
test.skip(!(globalThis as any).process?.env.NET, 'set NET=1 to hit Scryfall');
test.use({ viewport: { width: 1280, height: 800 } });

test('sample deck loads from Scryfall, then from the browser caches', async ({ page }) => {
  test.setTimeout(90_000);
  const status = () => page.locator('#status').textContent();
  await page.goto('/');
  await expect.poll(status, { timeout: 60_000 }).toMatch(/Card images ready/);
  const first = await status();
  console.log('first:', first);
  expect(first).toMatch(/\(0 from/);
  await page.screenshot({ path: 'shots/net-1.png' });
  // Clear the saved table so the reload resolves the decklist again.
  await page.evaluate(() => localStorage.removeItem('deckard-web:table:v1'));
  await page.reload();
  await expect.poll(status, { timeout: 30_000 }).toMatch(/Card images ready/);
  const second = await status();
  console.log('second:', second);
  // Every image the first load fetched comes back from the cache.
  const n = (t: string | null) => t?.match(/(\d+) loaded \((\d+) from/)?.slice(1).map(Number) ?? [];
  expect(n(first)[0]).toBeGreaterThan(5);
  expect(n(second)).toEqual([n(first)[0], n(first)[0]]);
});

test('real card art, held in hand and previewed (look at shots/net-*.png)', async ({ page }) => {
  test.setTimeout(90_000);
  type V3 = [number, number, number];
  await page.goto('/?test');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  await d('loadDecklist');
  await expect.poll(() => page.locator('#status').textContent(), { timeout: 60_000 }).toMatch(/Card images ready/);
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  const lib = await page.evaluate(() => (window as any).__deckard.summary().decklets[0].pos) as V3;
  await d('frames', 30);
  await page.screenshot({ path: 'shots/net-3-backs.png' }); // the library shows the Magic card back
  await d('hand', 'right', { tip: [lib[0], 0.01, lib[2]] as V3 }); await d('frames', 30);
  await d('hand', 'right', { trigger: true }); await d('frames', 4);
  // Hold the card up at reading distance, then keep still so the preview shows.
  await d('hand', 'right', { tip: [0.0, 0.25, 0.2] as V3 }); await d('frames', 120);
  await page.screenshot({ path: 'shots/net-2-held.png' });
  await d('hand', 'right', { trigger: false }); await d('frames', 10);
  await d('hand', 'right', { tip: [0.3, 0.01, 0.3] as V3 }); await d('frames', 10);
});
