import type { CardDef } from '../table';

// Hanafuda: 48 cards, four per month, for koi-koi and hachi-hachi. Art: the "traditional colours
// (black border)" SVG set on Wikimedia Commons by Louie Mantia and すけじょ (back by Spenĉjo),
// CC BY-SA 4.0; see public/packs/hanafuda/LICENSE.md. Served from this site, rasterized on load.

const MONTHS: [string, string, [string, string][]][] = [
  ['january', 'Pine', [['hikari', 'Crane and Sun (bright)'], ['tanzaku', 'Poetry Ribbon'], ['kasu-1', 'Pine'], ['kasu-2', 'Pine']]],
  ['february', 'Plum', [['tane', 'Bush Warbler'], ['tanzaku', 'Poetry Ribbon'], ['kasu-1', 'Plum'], ['kasu-2', 'Plum']]],
  ['march', 'Cherry', [['hikari', 'Curtain (bright)'], ['tanzaku', 'Poetry Ribbon'], ['kasu-1', 'Cherry'], ['kasu-2', 'Cherry']]],
  ['april', 'Wisteria', [['tane', 'Cuckoo'], ['tanzaku', 'Red Ribbon'], ['kasu-1', 'Wisteria'], ['kasu-2', 'Wisteria']]],
  ['may', 'Iris', [['tane', 'Eight-plank Bridge'], ['tanzaku', 'Red Ribbon'], ['kasu-1', 'Iris'], ['kasu-2', 'Iris']]],
  ['june', 'Peony', [['tane', 'Butterflies'], ['tanzaku', 'Blue Ribbon'], ['kasu-1', 'Peony'], ['kasu-2', 'Peony']]],
  ['july', 'Bush Clover', [['tane', 'Boar'], ['tanzaku', 'Red Ribbon'], ['kasu-1', 'Bush Clover'], ['kasu-2', 'Bush Clover']]],
  ['august', 'Susuki Grass', [['hikari', 'Full Moon (bright)'], ['tane', 'Geese'], ['kasu-1', 'Susuki Grass'], ['kasu-2', 'Susuki Grass']]],
  ['september', 'Chrysanthemum', [['tane', 'Sake Cup'], ['tanzaku', 'Blue Ribbon'], ['kasu-1', 'Chrysanthemum'], ['kasu-2', 'Chrysanthemum']]],
  ['october', 'Maple', [['tane', 'Deer'], ['tanzaku', 'Blue Ribbon'], ['kasu-1', 'Maple'], ['kasu-2', 'Maple']]],
  ['november', 'Willow', [['hikari', 'Rain Man (bright)'], ['tane', 'Swallow'], ['tanzaku', 'Red Ribbon'], ['kasu', 'Lightning']]],
  ['december', 'Paulownia', [['hikari', 'Phoenix (bright)'], ['kasu-1', 'Paulownia'], ['kasu-2', 'Paulownia'], ['kasu-3', 'Paulownia']]],
];

const BASE = 'packs/hanafuda/';
/** The art's shape (512×839) at Magic's height, so the two play at the same scale; real hanafuda are smaller (about 32×53 mm). */
const SIZE: [number, number] = [0.088 * 512 / 839, 0.088];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function hanafudaDeck(): { defs: CardDef[]; deck: string[] } {
  const defs: CardDef[] = [];
  for (const [month, plant, cards] of MONTHS) {
    for (const [kind, title] of cards) {
      const img = `${BASE}${month}-${kind}.svg`;
      defs.push({ key: `hanafuda:${month}-${kind}`, name: `${title} · ${cap(month)} (${plant})`, layout: 'hanafuda', faces: [{ name: title, img, imgLarge: img }], back: `${BASE}card-back.svg`, size: SIZE });
    }
  }
  return { defs, deck: defs.map(d => d.key) };
}
