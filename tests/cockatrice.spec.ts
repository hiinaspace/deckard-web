import { expect, test, type Page } from '@playwright/test';

// Cockatrice files through the page's own controls: the file button, a drop, and the Cards-from
// box. Every card, set and picture here is invented, and every request is served by the test.

const boot = async (page: Page) => {
  await page.goto('/?test&offline');
  await page.waitForFunction(() => '__deckard' in window);
};
const status = (page: Page) => page.locator('#status');
const choose = (page: Page, name: string, text: string) => page.evaluate(([name, text]) => {
  const dt = new DataTransfer(), input = document.getElementById('packFile') as HTMLInputElement;
  dt.items.add(new File([text], name));
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
}, [name, text]);
/** Drop a file on the page; true if the page took it (else the browser would navigate to it). */
const drop = (page: Page, name: string, text: string) => page.evaluate(([name, text]) => {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File([text], name));
  return !document.body.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
}, [name, text]);
// Clicks from inside the page: Playwright's own wait for drawn frames, which are slow in software WebGL.
const press = (page: Page, button: string, box?: string, text = '') => page.evaluate(([button, box, text]) => {
  if (box) (document.querySelector(box) as HTMLInputElement).value = text!;
  (document.querySelector(button!) as HTMLButtonElement).click();
}, [button, box, text]);
const open = (page: Page, url: string) => press(page, '#openSource', '#source', url);
const type = (page: Page, text: string) => press(page, '#load', '#deck', text);
/** The table's decks, each as its cards' definitions. */
const decks = (page: Page) => page.evaluate(() => {
  const s = (window as any).__deckard.state();
  return Object.values(s.decklets).filter((x: any) => !x.kind).map((x: any) => x.cards.map((c: string) => s.defs[s.cards[c].def]));
}) as Promise<{ key: string; name: string; faces: { name: string; img?: string }[] }[][]>;
const names = async (page: Page) => (await decks(page)).map(d => d.map(c => c.name).sort());

const list = (version: number | string, cards: string) => `<?xml version="1.0" encoding="UTF-8"?>
<cockatrice_carddatabase version="${version}">
  <sets><set><name>AAA</name><longname>First Invented Set</longname></set></sets>
  <cards>${cards}</cards>
</cockatrice_carddatabase>`;
const V4 = list(4, `
  <card><name>Test Newt</name><text>Does nothing.</text><prop><type>Newt</type></prop>
    <set rarity="common">AAA</set><set picurl="https://list.test/art/newt-b.png">BBB</set><set picurl="https://list.test/art/newt-c.png">CCC</set></card>
  <card><name>Paper Lamp &amp; Co</name><set picURL="art/lamp.png">AAA</set></card>
  <card><name>Blank Imp (Red)</name><set>AAA</set><related>Test Newt</related></card>`);
const V3 = list(3, `
  <card><name>Old Kettle</name><set muId="1" picURL="https://list.test/art/kettle.png">AAA</set><color>U</color><type>Pot</type><tablerow>1</tablerow></card>
  <card><name>Old Spoon</name><set>AAA</set><type>Pot</type><tablerow>1</tablerow></card>`);
const cod = (zones: string) => `<?xml version="1.0"?>
<cockatrice_deck version="1"><deckname>Invented</deckname><comments/>${zones}
  <sideboard_plan><name/><move_card_to_zone><card_name>Test Newt</card_name><start_zone>side</start_zone><target_zone>main</target_zone></move_card_to_zone></sideboard_plan>
</cockatrice_deck>`;
const COD = cod(`
  <zone name="main"><card number="3" name="Test Newt"/><card number="1" price="0" name="Blank Imp (Red)"/><card number="2" name="Nobody Home"/></zone>
  <zone name="side"><card number="4" name="Paper Lamp &amp; Co"/><card number="1" name="Test Newt"/></zone>
  <zone name="tokens"><card number="1" name="Old Spoon"/></zone>`);

/** Serve `files` at https://list.test; anything else there is a 404. */
const serve = (page: Page, files: Record<string, string>) => page.route('https://list.test/**', route => {
  const body = files[new URL(route.request().url()).pathname];
  return route.fulfill({ status: body === undefined ? 404 : 200, body: body ?? '', headers: { 'access-control-allow-origin': '*' } });
});

test('a v4 card list opened by URL is the card source for typed lists and .cod decks', async ({ page }) => {
  await serve(page, { '/my/invented.xml': V4 });
  await boot(page);
  await open(page, 'https://list.test/my/invented.xml');
  await expect(status(page)).toContainText('invented: decklists now load from this card list');
  expect(await decks(page)).toEqual([]);

  await type(page, '2 test newt\n1 Paper Lamp & Co\n1 Blank Imp (Red)\n1 Nobody Home');
  await expect(status(page)).toContainText('Loaded 4 invented cards; not found: Nobody Home');
  const [deck] = await decks(page);
  const card = (n: string) => deck.find(c => c.name === n)!;
  // Several printings: one card, with the first picture. A relative picture is beside the list.
  expect(new Set(deck.map(c => c.key)).size).toBe(3);
  expect(card('Test Newt').faces).toMatchObject([{ img: 'https://list.test/art/newt-b.png' }]);
  expect(card('Paper Lamp & Co').faces[0].img).toBe('https://list.test/my/art/lamp.png');
  expect(card('Blank Imp (Red)').faces).toEqual([{ name: 'Blank Imp (Red)' }]);

  await choose(page, 'My deck.cod', COD);
  await expect(status(page)).toContainText('Loaded 4 invented cards; not found: Nobody Home; 5 sideboard cards left out; 1 maybeboard or token card left out');
  expect(await names(page)).toEqual([['Blank Imp (Red)', 'Test Newt', 'Test Newt', 'Test Newt']]);
  await expect(page.locator('#deck')).toHaveValue('3 Test Newt\n1 Blank Imp (Red)\n2 Nobody Home');
});

test('a card list is recognised by content when its URL does not end in .xml', async ({ page }) => {
  await serve(page, { '/list': V3 });
  await boot(page);
  await open(page, 'https://list.test/list?id=7');
  await expect(status(page)).toContainText('decklists now load from this card list');
});

test('a dropped v3 card list and a dropped .cod work together; an empty box goes back to Scryfall', async ({ page }) => {
  await boot(page);
  expect(await drop(page, 'cards.xml', V3)).toBe(true);
  await expect(status(page)).toContainText('Cockatrice list: decklists now load from this card list');
  await expect(page.locator('#source')).toHaveAttribute('placeholder', /Cockatrice list/);
  expect(await drop(page, 'd.COD', cod('<zone name="main"><card number="2" name="Old Kettle"/><card number="1" name="Old Spoon"/></zone>'))).toBe(true);
  await expect(status(page)).toContainText('Loaded 3 Cockatrice list cards. Library');
  const [deck] = await decks(page);
  expect(deck.map(c => c.faces[0].img ?? null).sort()).toEqual(['https://list.test/art/kettle.png', 'https://list.test/art/kettle.png', null]);

  await open(page, '');
  await expect(status(page)).toContainText('Scryfall');
  await expect(page.locator('#source')).toHaveAttribute('placeholder', /^Cards from: Scryfall/);
});

test('a dropped list keeps only web pictures, and merges a card listed twice', async ({ page }) => {
  await boot(page);
  await drop(page, 'l.xml', list(4, `
    <card><name>Twin</name><set picurl="art/twin.png">AAA</set><set picurl="file:///twin.png">BBB</set></card>
    <card><name>Twin</name><set picurl="https://list.test/art/twin.png">CCC</set></card>
    <card><name>Loner</name><set picurl="art/loner.png">AAA</set></card>`));
  await expect(status(page)).toContainText('l: decklists now load');
  await type(page, '1 Twin\n1 Loner');
  await expect(status(page)).toContainText('Loaded 2 l cards');
  expect(Object.fromEntries((await decks(page))[0].map(c => [c.name, c.faces[0].img]))).toEqual({ Twin: 'https://list.test/art/twin.png', Loner: undefined });
});

test('a .cod deck loads through Scryfall by default, asking for its printings', async ({ page }) => {
  let asked: unknown;
  await page.route('https://api.scryfall.com/**', route => {
    asked = route.request().postDataJSON();
    return route.fulfill({
      json: { data: [{ id: 'x1', name: 'Test Newt', layout: 'normal', set: 'aaa', collector_number: '7' }, { id: 'x2', name: 'Old Spoon', layout: 'normal', set: 'bbb', collector_number: '1' }] },
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  await boot(page);
  await choose(page, 'd.cod', cod('<zone name="main"><card number="2" name="Test Newt" setShortName="AAA" collectorNumber="7" uuid="u"/><card number="1" name="Old Spoon"/></zone>'));
  await expect(status(page)).toContainText('Loaded 3 Magic (Scryfall) cards');
  expect(asked).toEqual({ identifiers: [{ set: 'aaa', collector_number: '7' }, { name: 'Old Spoon' }] });
  expect(await names(page)).toEqual([['Old Spoon', 'Test Newt', 'Test Newt']]);
});

/** Put two cards out from a dropped list, then check that `attempt` changes nothing. */
async function unchangedBy(page: Page, attempt: () => Promise<void>) {
  await drop(page, 'good.xml', V4);
  await expect(status(page)).toContainText('good: decklists now load');
  await type(page, '2 Test Newt');
  await expect(status(page)).toContainText('Loaded 2 good cards');
  const look = () => page.evaluate(() => JSON.stringify((window as any).__deckard.state()));
  const before = await look();
  await attempt();
  expect(await look()).toBe(before);
  await expect(page.locator('#deck')).toHaveValue('2 Test Newt');
  await press(page, '#load');
  await expect(status(page)).toContainText('Loaded 2 good cards');
}

test('bad files say what is wrong and leave the table, the decklist and the card source alone', async ({ page }) => {
  await boot(page);
  const files: [string, string, string][] = [
    ['a.cod', '<cockatrice_deck><zone', 'not well-formed XML'],
    ['b.cod', V4, "<cockatrice_carddatabase>, not Cockatrice's <cockatrice_deck>"],
    ['c.cod', cod(''), 'no cards in the main deck'],
    ['d.cod', cod('<zone name="side"><card number="2" name="Test Newt"/></zone>'), 'no cards in the main deck; 2 sideboard cards left out'],
    ['e.cod', cod('<zone name="main"><card number="999999999" name="Test Newt"/></zone>'), 'more than 10000 cards'],
    ['f.xml', V4.slice(0, -10), 'not well-formed XML'],
    ['g.xml', COD, "<cockatrice_deck>, not Cockatrice's <cockatrice_carddatabase>"],
    ['h.xml', list(4, ''), 'the card list is empty'],
    ['i.xml', list(9, '<card><name>Test Newt</name></card>'), 'card list version 9'],
    ['j.xml', '', 'not well-formed XML'],
  ];
  await unchangedBy(page, async () => {
    // All in one call: a round trip per file is slow where WebGL is drawn in software.
    const said = await page.evaluate(async files => {
      const out: string[] = [], el = document.getElementById('status')!;
      for (const [name, text] of files) {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([text], name));
        el.textContent = '';
        document.body.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
        for (let i = 0; i < 100 && !el.textContent; i++) await new Promise(r => setTimeout(r, 20));
        out.push(el.textContent!);
      }
      return out;
    }, files);
    files.forEach(([name, , why], i) => {
      expect(said[i]).toContain(`Couldn't open ${name}: `);
      expect(said[i]).toContain(why);
    });
  });
});

test('a bad card list URL says what is wrong and changes nothing', async ({ page }) => {
  await serve(page, { '/bad.xml': '<cockatrice_carddatabase version="4"><cards>', '/page': '<html><body/></html>', '/empty.xml': list(4, '') });
  await boot(page);
  await unchangedBy(page, async () => {
    for (const [path, why] of [['bad.xml', 'not well-formed XML'], ['page', 'the root element is <html>'], ['empty.xml', 'the card list is empty'], ['gone.xml', '404 from list.test']]) {
      const said = await page.evaluate(async url => (await (window as any).__deckard.openUrl(url)).status, `https://list.test/${path}`);
      expect(said).toContain(`Couldn't open that: ${why}`);
    }
  });
});
