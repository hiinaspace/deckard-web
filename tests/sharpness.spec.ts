import { expect, test } from '@playwright/test';

// Opt-in (SHOTS=1): renders the same card at reading distance with each card-filter setting,
// saves crops to shots/sharp-*.png and logs an edge-strength score (mean |Laplacian| of luma)
// and shimmer score (mean luma change when the card moves 0.2-0.6 mm) for each. Names give the
// bias each tap actually uses (the 4-tap filter samples one level sharper than its setting).
test.skip(!(globalThis as any).process?.env.SHOTS, 'set SHOTS=1 to render screenshots');
test.use({ viewport: { width: 1280, height: 800 } });

test('card filter sharpness', async ({ page }) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
  const d = (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
  await d('loadFixture');
  await page.evaluate(() => document.getElementById('panel')!.classList.add('collapsed'));
  // Draw from the face-up pile and hold the card face-on at arm's length (about 0.55 m).
  await d('hand', 'right', { tip: [-0.225, 0.03, 0.04] }); await d('frames', 40);
  await d('hand', 'right', { trigger: true }); await d('frames', 5);
  const at = (dx: number) => d('hand', 'right', { tip: [0.0 + dx, 0.14, -0.05], pitch: 50 });
  await at(0); await d('frames', 120);
  const s0 = await d('frames', 1) as { decklets: { heldBy: string | null; pos: number[] }[] };
  console.log('held at', JSON.stringify(s0.decklets.find(x => x.heldBy === 'right')?.pos));
  await page.screenshot({ path: 'shots/sharp-scene.png' });
  const box = { x: 596, y: 232, width: 70, height: 86 }; // the held card (about 9:1 minification)
  const luma = async (png: { toString(enc: 'base64'): string }) => page.evaluate(async b64 => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
    const { data } = g.getImageData(0, 0, img.width, img.height);
    const out: number[] = [];
    for (let i = 0; i < data.length; i += 4) out.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    return { w: img.width, h: img.height, l: out };
  }, png.toString('base64'));
  const lap = (m: { w: number; h: number; l: number[] }) => {
    let sum = 0, n = 0; const L = (x: number, y: number) => m.l[y * m.w + x];
    for (let y = 1; y < m.h - 1; y++) for (let x = 1; x < m.w - 1; x++) { sum += Math.abs(4 * L(x, y) - L(x - 1, y) - L(x + 1, y) - L(x, y - 1) - L(x, y + 1)); n++; }
    return sum / n;
  };
  const scores: Record<string, { edge: number; shimmer: number }> = {};
  for (const [name, ss, bias] of [['1x-b0', false, 0], ['1x-b-1', false, -1], ['4x-b-1', true, 0], ['4x-b-2', true, -1], ['4x-b-2.5', true, -1.5]] as const) {
    await d('setCardFilter', ss, bias);
    await at(0); await d('frames', 30);
    const a = await luma(await page.screenshot({ clip: box, path: `shots/sharp-${name}.png` }));
    // Shimmer: move the card a fraction of a pixel and see how much the image changes.
    let shimmer = 0;
    for (const dx of [0.0002, 0.0004, 0.0006]) {
      await at(dx); await d('frames', 30);
      const b = await luma(await page.screenshot({ clip: box }));
      let diff = 0; for (let i = 0; i < a.l.length; i++) diff += Math.abs(a.l[i] - b.l[i]);
      shimmer += diff / a.l.length / 3;
    }
    scores[name] = { edge: +lap(a).toFixed(2), shimmer: +shimmer.toFixed(2) };
  }
  console.log('edge strength', JSON.stringify(scores));
  expect(scores['4x-b-2'].edge).toBeGreaterThan(scores['1x-b0'].edge);
  expect(scores['4x-b-2'].shimmer).toBeLessThan(scores['1x-b-1'].shimmer);
});
