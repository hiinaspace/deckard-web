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
