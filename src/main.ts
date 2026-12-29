import * as THREE from 'three';
import { floorMaterial } from './surfaces';
import { QuadPreview } from './xrlayer';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { cardBias, cardSS, fixtureDecks, parseDeck, SAMPLE_DECK, Textures, type DeckLine } from './cards';
import { cockatriceSource, deckLinesText, leftOut, parseCod } from './cockatrice';
import { CENTER, DECK_X, MAT, setCardScale } from './dims';
import { FlatInput } from './flat';
import { HANDS, ScriptInput, XRInput, type HandName, type InputBackend, type InputFrame } from './input';
import { deckletCells, deckletMatrix, Interaction, TABLE_BASE_Q } from './interaction';
import { GRID_DZ } from './dims';
import { emptyTable, type CardDef, type Op, type TableState, type Quat4 } from './table';
import { tipOffset, TUNE } from './tune';
import { HandsView, TableView } from './view';
import { DebugView, type LogEntry } from './debug';
import { WristMenu } from './menu';
import { Sound, type SoundKind } from './sound';
import { Avatars } from './net/avatars';
import { loadPackUrl, loadPackZip, type Pack } from './packs/pack';
import { cgsSource, fetchText, scryfall, type CgsGame, type CardSource } from './sources';
import { physicsReady, preloadPhysics, restMismatch } from './dicesim';
import { localLinks } from './net/link';
import { Mirror, poseOf } from './net/mirror';
import { remoteLinks } from './net/remote-link';
import { Guest, Host, type Pose, type Sync, type SyncEvents } from './net/sync';
import { seatPoint, seatQuat, seatViewTransform } from './seats';

const params = new URLSearchParams(location.search);
const TEST = params.has('test');
const SAVE_KEY = 'deckard-web:table:v1';
const TABLE_KEY = 'deckard-web:table-pose:v1';

// ---- renderer and scene ------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.getElementById('app')!.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1d2026);
// Image-based light from a procedural room gives the cards their sheen; a key light from above
// and behind the player adds a highlight. No shadow maps.
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.45;
  pmrem.dispose();
}
scene.add(new THREE.HemisphereLight(0xfff4e0, 0x303040, 0.35));
const sun = new THREE.DirectionalLight(0xfff1dc, 1.3);
sun.position.set(0.4, 2.2, 1.2);
scene.add(sun);
// A plank floor that fades into the background, so the room has no hard edge.
scene.fog = new THREE.Fog(0x1d2026, 2.5, 7);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), floorMaterial(10, renderer.capabilities.getMaxAnisotropy()));
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.02, 50);

const tex = new Textures(renderer);
tex.network = !params.has('offline');
tex.onLoadsSettled = () => {
  const l = tex.loads;
  status(`Card images ready: ${l.done - l.failed} loaded (${l.cached} from this browser's cache)${l.failed ? `, ${l.failed} failed` : ''}.`);
};
const view = new TableView(tex);
// userRoot: where the table stands for this player (moved by grabbing the world). The table
// itself turns inside it so this player's seat is the side nearest them.
const userRoot = new THREE.Group();
scene.add(userRoot);
userRoot.add(view.root);
const tableRoot = view.root;

function loadTablePose() {
  try {
    const p = JSON.parse(localStorage.getItem(TABLE_KEY) ?? 'null');
    if (p && !TEST) { userRoot.position.fromArray(p.pos); userRoot.rotation.y = p.yaw; return; }
  } catch { /* default */ }
  userRoot.position.set(0, 0.76, -0.4);
}
loadTablePose();

camera.position.copy(userRoot.position).add(new THREE.Vector3(0, 0.55, 0.44));
camera.lookAt(userRoot.position.clone().add(new THREE.Vector3(0, 0, -0.02)));

// ---- state ------------------------------------------------------------------------------

let state: TableState = emptyTable(TEST ? 1234 : undefined);
const xrInput = new XRInput(renderer);
const flatInput = new FlatInput(camera, renderer.domElement, userRoot);
const scriptInput = new ScriptInput();
const backend = (): InputBackend => (renderer.xr.isPresenting ? xrInput : TEST ? scriptInput : flatInput);

const ix = new Interaction(state, tableRoot, (h, amp, ms) => backend().haptic(h, amp, ms));
const hands = new HandsView(tex);
tableRoot.add(hands.group);
const debug = new DebugView();
tableRoot.add(debug.group);
debug.enabled = params.has('debug');

// Per-browser settings that aren't sizes.
const SETTINGS_KEY = 'deckard-web:settings:v1';
const settings: { sound: boolean; vrScale: number; texBias: number; foveation: number; ss: boolean; quad: boolean } = { sound: true, vrScale: 1, texBias: TUNE.texBias, foveation: 0, ss: true, quad: true, ...(TEST ? {} : JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')) };
cardBias.value = settings.texBias;
cardSS.value = settings.ss ? 1 : 0;
const saveSettings = () => { if (!TEST) localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); sound.enabled = settings.sound; };

const sound = new Sound();
sound.enabled = settings.sound;
// Browsers start audio only from a user gesture.
for (const ev of ['pointerdown', 'keydown'] as const) addEventListener(ev, () => sound.unlock());
const worldAt = (p: ArrayLike<number> | THREE.Vector3) => (p instanceof THREE.Vector3 ? p.clone() : new THREE.Vector3(p[0], p[1], p[2])).applyMatrix4(tableRoot.matrixWorld);
const handsMid = () => ix.hands.left.tip.clone().add(ix.hands.right.tip).multiplyScalar(0.5);
const OP_SOUND: Partial<Record<Op['t'], SoundKind>> = { draw: 'draw', merge: 'merge', tap: 'tap', flipFace: 'flip', turnOver: 'flip', shuffle: 'shuffle', spawnItem: 'draw', remove: 'merge', moveDie: 'tap', setCounter: 'click', roll: 'dice' };
function opSound(op: Op) {
  if (op.t === 'spawnItem' && op.kind === 'bag') return;
  if (op.t === 'roll') { sound.play('dice', worldAt(op.pos)); return; }
  if (op.t === 'place') { if (op.tabled) sound.play('place', worldAt(op.pos)); return; }
  const kind = OP_SOUND[op.t];
  if (!kind) return;
  const id = 'd' in op ? op.d : 'from' in op ? op.from : 'dst' in op ? op.dst : undefined;
  const d = id ? state.decklets[id] : undefined;
  sound.play(kind, d ? worldAt(d.pos) : undefined);
}
function eventSound(msg: string) {
  if (msg === 'spread') sound.play('spread', worldAt(handsMid()));
  else if (msg === 'collapse' || /^session end .*grid=true committed=false/.test(msg)) sound.play('collapse', worldAt(handsMid()));
  else if (msg.startsWith('spread refused')) sound.play('refuse', worldAt(handsMid()));
  else if (msg.startsWith('menu: ')) sound.play('click', worldAt(menu.group.position));
}

let sessionScale = 1;
let clearArmed = -1;
const clearIsArmed = () => clearArmed >= 0 && clock - clearArmed < 3000;
const menu = new WristMenu([
  { label: () => `Card − (${sizes.card.toFixed(2)}×)`, act: () => sizes.nudge('card', -0.1) },
  { label: () => 'Card +', act: () => sizes.nudge('card', 0.1) },
  { label: () => `Preview − (${sizes.preview.toFixed(2)}×)`, act: () => sizes.nudge('preview', -0.1) },
  { label: () => 'Preview +', act: () => sizes.nudge('preview', 0.1) },
  { label: () => 'Load decklist', act: () => void loadDeck(deckText.value) },
  { label: () => 'Offline deck', act: () => loadFixture() },
  { label: () => 'Hanafuda', act: () => void openPack(HANAFUDA) },
  { label: () => 'Checkers', act: () => void openPack(SAMPLER) },
  {
    label: () => (clearIsArmed() ? 'Press again to clear' : 'Clear table'),
    act: () => {
      if (clearIsArmed()) { clearArmed = -1; newTable(); if (!TEST) spawnKit(); status('Empty table.'); } else clearArmed = clock;
      menu.refresh();
    },
  },
  { label: () => `Mirror match: ${mirror ? 'on' : 'off'}`, act: () => toggleMirror() },
  { label: () => `Debug: ${debug.enabled ? 'on' : 'off'}`, act: () => { debug.enabled = !debug.enabled; menu.refresh(); } },
  { label: () => `Sound: ${settings.sound ? 'on' : 'off'}`, act: () => { settings.sound = !settings.sound; saveSettings(); menu.refresh(); } },
  {
    // Mip bias for card faces: how far past the GPU's choice to sample sharper (live).
    label: () => `Sharpness ${(-settings.texBias).toFixed(1)}`,
    act: () => {
      const steps = [-1, -1.5, -2, 0, -0.5];
      settings.texBias = steps[(steps.indexOf(settings.texBias) + 1) % steps.length];
      cardBias.value = settings.texBias;
      saveSettings(); menu.refresh();
    },
  },
  {
    // Preview drawn as a WebXR quad layer (sharper: the compositor samples it directly) or a mesh.
    label: () => `Preview: ${!QuadPreview.available() ? 'mesh (no layers)' : settings.quad ? 'layer' : 'mesh'}`,
    act: () => { settings.quad = !settings.quad; quad.enabled = settings.quad; saveSettings(); menu.refresh(); },
    dim: () => !QuadPreview.available(),
  },
  {
    // Card filtering: 4 supersampled taps per pixel, or 1 (for A/B in the headset).
    label: () => `Card filter ${settings.ss ? '4×' : '1×'}`,
    act: () => { settings.ss = !settings.ss; cardSS.value = settings.ss ? 1 : 0; saveSettings(); menu.refresh(); },
  },
  {
    // Fixed foveation (lower resolution toward the lens edges); applies live if the browser has it.
    label: () => `Foveation ${['off', 'low', 'high'][[0, 0.5, 1].indexOf(settings.foveation)] ?? settings.foveation}`,
    act: () => {
      const steps = [0, 0.5, 1];
      settings.foveation = steps[(steps.indexOf(settings.foveation) + 1) % steps.length];
      renderer.xr.setFoveation(settings.foveation);
      logEvent(`foveation ${settings.foveation} (reported ${renderer.xr.getFoveation() ?? 'n/a'})`);
      saveSettings(); menu.refresh();
    },
  },
  {
    // Render resolution relative to the runtime's recommendation; applies when VR next starts.
    label: () => `VR res ${settings.vrScale}×${renderer.xr.isPresenting && settings.vrScale !== sessionScale ? ' (re-enter)' : ''}`,
    act: () => {
      const steps = [1, 1.25, 1.5, 0.8];
      settings.vrScale = steps[(steps.indexOf(settings.vrScale) + 1) % steps.length];
      saveSettings(); menu.refresh();
    },
  },
  {
    span: 2,
    label: () => (renderer.xr.isPresenting ? 'Exit VR' : 'Close menu'),
    act: () => { if (renderer.xr.isPresenting) void renderer.xr.getSession()?.end(); else menu.close(); },
  },
]);
menu.hint = 'Move the table: grip with both hands on nothing, drag';
tableRoot.add(menu.group);
menu.onHaptic = (h, amp, ms) => backend().haptic(h, amp, ms);

const statusEl = document.getElementById('status')!;
const status = (s: string) => { statusEl.textContent = s; menu.status = s; };
const opLog: Op[] = [];
let saveTimer = 0;
ix.onOp = (op, r) => {
  if (!r.ok) { console.debug('op refused', op.t, r.why); return; }
  opLog.push(op);
  opSound(op);
  saveSoon();
};
function saveSoon() {
  // A guest's table is the host's: don't let it overwrite this browser's own saved table.
  if (TEST || sync?.role === 'guest') return;
  clearTimeout(saveTimer); saveTimer = window.setTimeout(() => localStorage.setItem(SAVE_KEY, JSON.stringify(state)), 300);
}
const eventLog: LogEntry[] = [];
function logEvent(msg: string) { eventSound(msg); eventLog.push({ t: clock, msg }); if (eventLog.length > 200) eventLog.shift(); console.debug('event', msg); }
ix.onEvent = logEvent;
ix.onThrow = (id, from, path) => view.throwFrom(id, from, path);
void preloadPhysics();
menu.onEvent = logEvent;

function setState(s: TableState) {
  state = s;
  ix.state = s;
  ix.reset();
  if (sync?.role === 'host') sync.replace(s);
}

// ---- multiplayer: host / guest sync, remote players, the mirror match ----------------------

let sync: Sync | null = null;
let mirror: Mirror | null = null;
const avatars = new Avatars();
tableRoot.add(avatars.group);
/** What each remote seat holds right now (from its pose stream), drawn where its hands are. */
const remoteHeld = new Map<number, Pose['held']>();
let lastPoseSent = 0;
const syncEvents: SyncEvents = {
  reset: s => {
    setState(s);
    if (sync?.role === 'guest') setSeat(sync.seat);
  },
  remoteOp: (op, by) => {
    // Ops and poses share one ordered channel: whatever that seat held is settled by this op.
    remoteHeld.delete(by);
    opSound(op);
    if (op.t === 'roll') { const from = view.shownPose(op.d); if (from) view.throwFrom(op.d, from, op.path); }
    saveSoon();
  },
  pose: (seat, pose) => { avatars.set(seat, pose, clock); remoteHeld.set(seat, pose.held); },
  seats: list => { for (const s of avatars.seats()) if (!list.includes(s)) { avatars.drop(s); remoteHeld.delete(s); } updateNetPanel(); },
  status: msg => { status(msg); logEvent(`net: ${msg}`); },
};

/** Turn the table so `seat` is the side nearest this player. */
function setSeat(seat: number) {
  seatViewTransform(seat, tableRoot);
  ix.reset();
}
const mySeat = () => sync?.seat ?? 0;
/** A table-space point on my side: (x, z) as seen from seat 0, turned round to my seat. */
const atMySeat = (x: number, z: number) => seatPoint(mySeat(), x, z);

function becomeHost(): Host {
  if (sync?.role === 'host') return sync as Host;
  const h = new Host(state, syncEvents);
  sync = h;
  ix.applier = op => h.dispatch(op);
  return h;
}

function becomeGuest(): Guest {
  const g = new Guest(state, syncEvents);
  sync = g;
  ix.applier = op => g.dispatch(op);
  return g;
}

let stopLinks: (() => void) | null = null;
let inviteUrl = '';
/** Host this table online (Trystero over public Nostr relays; a random room and password). */
function hostOnline() {
  const h = becomeHost();
  if (stopLinks) return;
  const room = crypto.randomUUID(), password = crypto.randomUUID();
  inviteUrl = `${location.origin}${location.pathname}#join=${room}.${password}`;
  stopLinks = remoteLinks({ room, password, onError: m => status(m) }, h.connect);
  status('Hosting online: send the invite link.');
  updateNetPanel();
}
function joinOnline(code: string) {
  const [room, password] = code.split('.');
  if (!room || !password) { status('Bad invite link.'); return; }
  const g = becomeGuest();
  stopLinks = remoteLinks({ room, password, onError: m => status(m) }, g.connect);
  status('Joining…');
}
/** Same-browser tables (two tabs): BroadcastChannel signaling, WebRTC data channel, no relays. */
function localRoom(name: string, host: boolean) {
  const n = host ? becomeHost() : becomeGuest();
  stopLinks = localLinks(name, host, n.connect);
  status(host ? `Hosting local room "${name}".` : `Joining local room "${name}"…`);
}

function toggleMirror(lagMs = Number(params.get('lag') ?? 60)) {
  if (mirror) {
    mirror.close(); mirror = null;
    avatars.drop(1); remoteHeld.delete(1);
    status('Mirror match off.');
  } else {
    if (sync?.role === 'guest') { status('The mirror match needs this table to be the host.'); return; }
    mirror = new Mirror(becomeHost(), lagMs, logEvent);
    status(`Mirror match: your clone sits across the table (${lagMs} ms lag each way).`);
  }
  updateNetPanel(); menu.refresh();
}

const netEl = document.getElementById('net')!;
function updateNetPanel() {
  const who = sync ? `${sync.role === 'host' ? 'Hosting' : `Seat ${sync.seat + 1}`}; players: ${[mySeat(), ...sync.peers()].sort().map(s => s + 1).join(', ')}` : 'Single player';
  netEl.innerHTML = '';
  const line = document.createElement('div');
  line.textContent = who + (mirror ? ' (mirror match)' : '');
  netEl.append(line);
  if (inviteUrl) {
    const a = document.createElement('input');
    a.readOnly = true; a.value = inviteUrl; a.style.width = '100%';
    a.addEventListener('focus', () => { a.select(); void navigator.clipboard?.writeText(inviteUrl); });
    netEl.append(a);
  }
}

/** Remote holds: draw what other players hold where their hands are (unless I hold it too). */
function applyRemoteHolds() {
  for (const held of remoteHeld.values()) {
    for (const [id, pos, quat] of held) {
      const d = state.decklets[id];
      if (!d || ix.heldBy(id)) continue;
      d.pos = [...pos]; d.quat = [...quat]; d.tabled = false;
    }
  }
}

/** This frame's input in table space (the mirror acts on it turned half round). */
function tableFrame(input: InputFrame): InputFrame {
  tableRoot.updateWorldMatrix(true, true);
  const inv = tableRoot.matrixWorld.clone().invert();
  const invQ = tableRoot.getWorldQuaternion(new THREE.Quaternion()).invert();
  const hand = (h: InputFrame['hands']['left']) => ({ ...h, gripPos: h.gripPos.clone().applyMatrix4(inv), gripQuat: invQ.clone().multiply(h.gripQuat), aimQuat: invQ.clone().multiply(h.aimQuat), tipPos: h.tipPos?.clone().applyMatrix4(inv) });
  return { headPos: input.headPos.clone().applyMatrix4(inv), headQuat: invQ.clone().multiply(input.headQuat), hands: { left: hand(input.hands.left), right: hand(input.hands.right) } };
}

function netStep(input: InputFrame, dt: number) {
  applyRemoteHolds();
  mirror?.step(tableFrame(input), dt, clock);
  if (sync && sync.peers().length && clock - lastPoseSent >= 50) { lastPoseSent = clock; sync.sendPose(poseOf(ix)); }
  avatars.update(clock);
}

const tabledQ = () => [TABLE_BASE_Q.x, TABLE_BASE_Q.y, TABLE_BASE_Q.z, TABLE_BASE_Q.w] as [number, number, number, number];

function spawnDeck(defs: CardDef[], deck: string[], x: number, faceUp: boolean, shuffle: boolean) {
  tex.preload(defs);
  // On my side of the table, turned to face my seat.
  const [px, pz] = atMySeat(x, 0.04);
  const q = seatQuat(mySeat()).multiply(TABLE_BASE_Q);
  return ix.dispatch({ t: 'spawn', defs, deck, faceUp, shuffle, pos: [px, 0.0002, pz], quat: q.toArray() as Quat4, tabled: true });
}

function newTable() {
  setState(emptyTable(TEST ? 1234 : undefined));
  localStorage.removeItem(SAVE_KEY);
}

/**
 * Udon's kit: bags of counters, dice and notecards on the right of the table, and a life
 * counter at 20 by the player's left. Added to new and loaded tables (and to restored ones that
 * predate it); the test fixture leaves it out unless a test asks.
 */
/** Udon's kit, square to the table and read from my seat: bags right of my side, a life counter left. */
function spawnKit() {
  const q = seatQuat(mySeat()).multiply(TABLE_BASE_Q).toArray() as Quat4;
  const at = (x: number, z: number): [number, number, number] => { const [px, pz] = atMySeat(x, z); return [px, 0.0002, pz]; };
  if (!Object.values(state.decklets).some(d => d.kind === 'bag')) {
    (['counter', 'dice', 'note'] as const).forEach((bag, i) =>
      ix.dispatch({ t: 'spawnItem', kind: 'bag', bag, pos: at(0.405, -0.1 + i * 0.085), quat: q, tabled: true }));
  }
  if (!Object.values(state.decklets).some(d => d.kind === 'counter')) {
    ix.dispatch({ t: 'spawnItem', kind: 'counter', counter: 20, pos: at(-0.375, 0.12), quat: q, tabled: true });
  }
}

function loadFixture() {
  newTable();
  const fx = fixtureDecks();
  spawnDeck(fx.defs, fx.library, DECK_X, false, true);
  spawnDeck([], fx.pile, -DECK_X, true, false);
  if (!TEST) spawnKit();
  status('Loaded the offline fixture: a face-down library (right) and a face-up pile (left).');
}

const loadDeck = (text: string) => loadLines(parseDeck(text));

/** Put a deck out from the current card source. `note` goes on the status, after what was found. */
async function loadLines(lines: DeckLine[], note = '') {
  if (!lines.length) { status('No cards in that list.'); return; }
  try {
    const { defs, deck, missing } = await source.resolve(lines, status);
    if (!deck.length) { status(`Nothing found. Missing: ${missing.join(', ')}${note}`); return; }
    // At a shared table a deck joins it; alone, it replaces the table.
    if (!sync?.peers().length && sync?.role !== 'guest') { newTable(); spawnKit(); }
    spawnDeck(defs, deck, DECK_X, false, true);
    status(`Loaded ${deck.length} ${source.name} cards${missing.length ? `; not found: ${missing.join(', ')}` : ''}${note}. Library is face-down on the right.${source.credit && source !== scryfall ? ` ${source.credit}` : ''}`);
  } catch (error) {
    status(`Deck load failed: ${error}`);
  }
}

const HANAFUDA = 'packs/hanafuda/pack.json', SAMPLER = 'packs/sampler/pack.json';
const PLAYING_CARDS = 'https://www.cardgamesimulator.com/games/Standard/cgs.json';

/** Where "Load decklist" finds cards: Scryfall, a Card Game Simulator game or a Cockatrice card list. */
let source: CardSource = scryfall;

/** Change the card source; the box shows its URL, or its name when it came from a file. */
function setSource(s: CardSource, url = '') {
  source = s;
  sourceInput.value = url;
  sourceInput.placeholder = s === scryfall || url ? SOURCE_HINT : `Cards from: ${s.name} (a file). Open with this box empty for Scryfall`;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Open a file from the file button or dropped on the page: a pack .zip, a Cockatrice .cod deck or cards.xml. */
async function openFile(f: File) {
  if (/\.zip$/i.test(f.name)) { await openPack(await f.arrayBuffer()); return; }
  try {
    const xml = await f.text();
    if (/\.cod$/i.test(f.name)) {
      const deck = parseCod(xml);
      deckText.value = deckLinesText(deck.lines);
      await loadLines(deck.lines, leftOut(deck));
    } else {
      setSource(cockatriceSource(xml, f.name));
      status(`${source.name}: decklists now load from this card list.`);
    }
  } catch (e) {
    status(`Couldn't open ${f.name}: ${message(e)}.`);
  }
}

/**
 * Open a URL: a Deckard pack.json goes on the table; a Card Game Simulator game (cgs.json)
 * becomes the card source for decklists, and its first ready-made deck is loaded; a Cockatrice
 * card list (XML) becomes the card source.
 */
async function openUrl(url: string) {
  url = url.trim();
  if (!url || /^scryfall$/i.test(url)) { setSource(scryfall); status('Decklists load Magic cards from Scryfall.'); return; }
  if (/pack\.json(\?|#|$)/i.test(url)) { await openPack(url); return; }
  status('Opening game…');
  try {
    const abs = new URL(url, location.href).href, text = await fetchText(abs);
    // Told apart by content: a card list's URL needn't end in .xml.
    const xml = /^\uFEFF?\s*</.test(text) || /\.xml$/i.test(new URL(abs).pathname);
    const s = xml ? cockatriceSource(text, abs) : await cgsSource(JSON.parse(text) as CgsGame, abs);
    setSource(s, url);
    const decks = await s.decks();
    if (decks.length) {
      deckText.value = decks[0].text;
      await loadDeck(decks[0].text);
      if (decks.length > 1) status(`${statusEl.textContent} Other decks: ${decks.slice(1).map(d => d.name).join(', ')}.`);
    } else status(`${s.name}: decklists now load from this ${xml ? 'card list' : 'game'}. ${s.credit ?? ''}`);
  } catch (e) {
    status(`Couldn't open that: ${message(e)}`);
  }
}

/** Load a pack (a pack.json URL, or a zip's bytes) and put it out. */
async function openPack(src: string | ArrayBuffer) {
  status('Loading pack…');
  try {
    const pack = typeof src === 'string' ? await loadPackUrl(src) : await loadPackZip(src);
    spawnPack(pack);
    return pack;
  } catch (e) {
    status(`Pack failed: ${message(e)}`);
    return null;
  }
}

/**
 * A pack on my side: decks right then left (as Magic's library and pile), pieces in a row in
 * front of me, and anything big (a board) in the middle of the table. Alone, on a fresh table.
 */
function spawnPack(pack: Pack) {
  if (!sync?.peers().length && sync?.role !== 'guest') { newTable(); if (!TEST) spawnKit(); }
  pack.decks.forEach((d, i) => spawnDeck(pack.defs, d.keys, i % 2 ? -DECK_X : DECK_X, d.faceUp, d.shuffle));
  const q = seatQuat(mySeat()).multiply(TABLE_BASE_Q).toArray() as Quat4;
  let x = -0.28;
  for (const { def, count } of pack.pieces) {
    if (def.foot > 0.15) {
      const [px, pz] = atMySeat(CENTER.x, CENTER.z);
      ix.dispatch({ t: 'spawnPieces', def, n: 1, pos: [px, 0.0002, pz], quat: q, tabled: true });
      continue;
    }
    for (let left = count; left > 0; left -= 8) {
      const n = Math.min(8, left), pitch = def.foot * 1.15;
      x += pitch * 1.5;
      const [px, pz] = atMySeat(x, 0.12);
      ix.dispatch({ t: 'spawnPieces', def, n, pos: [px, 0.0002, pz], quat: q, tabled: true });
      x += pitch * 1.5 + 0.01;
    }
  }
  const nCards = pack.decks.reduce((a, d) => a + d.keys.length, 0), nPieces = pack.pieces.reduce((a, p) => a + p.count, 0);
  status(`${pack.name}: ${[nCards && `${nCards} cards`, nPieces && `${nPieces} pieces`].filter(Boolean).join(', ')}.` +
    (pack.local && sync?.peers().length ? ' Its art is from a zip on this computer, so other players see blanks; host packs at a URL to share them.' : '') +
    (pack.credit ? ` ${pack.credit}` : ''));
}

function restore() {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null') as TableState | null;
    if (s?.v === 1 && Object.keys(s.decklets).length) { setState(s); spawnKit(); status('Restored the last table from this browser.'); return true; }
  } catch { /* ignore */ }
  return false;
}

// ---- UI --------------------------------------------------------------------------------

const deckText = document.getElementById('deck') as HTMLTextAreaElement;
deckText.value = localStorage.getItem('deckard-web:decklist') ?? SAMPLE_DECK;
document.getElementById('load')!.addEventListener('click', () => {
  localStorage.setItem('deckard-web:decklist', deckText.value);
  void loadDeck(deckText.value);
});
document.getElementById('fixture')!.addEventListener('click', loadFixture);
document.getElementById('hanafuda')!.addEventListener('click', () => void openPack(HANAFUDA));
document.getElementById('sampler')!.addEventListener('click', () => void openPack(SAMPLER));
document.getElementById('playingCards')!.addEventListener('click', () => void openUrl(PLAYING_CARDS));
const sourceInput = document.getElementById('source') as HTMLInputElement;
const SOURCE_HINT = sourceInput.placeholder;
document.getElementById('openSource')!.addEventListener('click', () => void openUrl(sourceInput.value));
sourceInput.addEventListener('keydown', e => { if (e.key === 'Enter') void openUrl(sourceInput.value); });
const packFile = document.getElementById('packFile') as HTMLInputElement;
document.getElementById('loadPack')!.addEventListener('click', () => packFile.click());
packFile.addEventListener('change', async () => {
  const f = packFile.files?.[0];
  if (f) await openFile(f);
  packFile.value = '';
});
// A pack zip, .cod deck or cards.xml dropped anywhere on the page.
addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
addEventListener('drop', async e => {
  const f = e.dataTransfer?.files[0];
  if (!f || !/\.(zip|cod|xml)$/i.test(f.name)) return;
  e.preventDefault();
  await openFile(f);
});
document.getElementById('clear')!.addEventListener('click', () => {
  if (sync?.role === 'guest') { status('Only the host can clear the table.'); return; }
  newTable(); if (!TEST) spawnKit(); status('Empty table.');
});
document.getElementById('hide')!.addEventListener('click', () => document.getElementById('panel')!.classList.toggle('collapsed'));
const activeEl = document.getElementById('active')!;

// Size settings (saved per browser): card scale on the table, and preview size.
const SIZE_KEY = 'deckard-web:sizes:v1';
let sizes!: { card: number; preview: number; nudge(which: 'card' | 'preview', by: number): void };
const BASE_PREVIEW_H = TUNE.previewHeight;
function applySizes(card: number, preview: number) {
  setCardScale(card);
  TUNE.previewHeight = BASE_PREVIEW_H * preview;
  (document.getElementById('cardScaleOut') as HTMLOutputElement).value = `${card.toFixed(2)}×`;
  (document.getElementById('previewScaleOut') as HTMLOutputElement).value = `${preview.toFixed(2)}×`;
}
{
  const cardIn = document.getElementById('cardScale') as HTMLInputElement;
  const prevIn = document.getElementById('previewScale') as HTMLInputElement;
  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null');
    if (saved && !TEST) { cardIn.value = String(saved.card); prevIn.value = String(saved.preview); }
    if (TEST) { cardIn.value = '1'; prevIn.value = '1'; } // tests are written against real-size cards
  } catch { /* defaults */ }
  const onInput = () => {
    applySizes(Number(cardIn.value), Number(prevIn.value));
    if (!TEST) localStorage.setItem(SIZE_KEY, JSON.stringify({ card: Number(cardIn.value), preview: Number(prevIn.value) }));
    menu.refresh();
  };
  sizes = {
    get card() { return Number(cardIn.value); },
    get preview() { return Number(prevIn.value); },
    nudge(which: 'card' | 'preview', by: number) {
      const el = which === 'card' ? cardIn : prevIn;
      const v = THREE.MathUtils.clamp(Math.round((Number(el.value) + by) * 20) / 20, Number(el.min), Number(el.max));
      el.value = String(v);
      onInput();
    },
  };
  cardIn.addEventListener('input', onInput);
  prevIn.addEventListener('input', onInput);
  applySizes(Number(cardIn.value), Number(prevIn.value));
}
flatInput.onSwitch = h => { activeEl.textContent = h; };
addEventListener('keydown', e => {
  if (e.target instanceof HTMLTextAreaElement) return;
  if (e.key === 'g' || e.key === 'G') { debug.enabled = !debug.enabled; menu.refresh(); }
  if (e.key === 'm' || e.key === 'M') menu.toggleTable();
});

const vrButton = document.getElementById('vr') as HTMLButtonElement;
async function setupVR() {
  if (!navigator.xr) { vrButton.textContent = 'No WebXR here'; return; }
  const ok = await navigator.xr.isSessionSupported('immersive-vr').catch(() => false);
  if (!ok) { vrButton.textContent = 'VR not available'; return; }
  vrButton.disabled = false;
  vrButton.textContent = 'Enter VR';
  vrButton.addEventListener('click', async () => {
    sound.unlock();
    const session = await navigator.xr!.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking', 'layers'] });
    sessionScale = settings.vrScale;
    renderer.xr.setFramebufferScaleFactor(sessionScale);
    await renderer.xr.setSession(session);
    // three.js defaults fixed foveation to the maximum, which blurs cards held off-centre.
    renderer.xr.setFoveation(settings.foveation);
    const native = XRWebGLLayer.getNativeFramebufferScaleFactor?.(session);
    const vp = renderer.xr.getCamera().cameras[0]?.viewport;
    logEvent(`xr scale ${sessionScale}× foveation ${renderer.xr.getFoveation() ?? 'n/a'} layers ${session.enabledFeatures?.includes('layers') ? 'on' : 'off'}${QuadPreview.available() ? ' quad-api' : ''} (native ${native?.toFixed(2) ?? '?'})${vp ? ` eye ${vp.z}x${vp.w}` : ''}`);
    session.addEventListener('end', () => { ix.reset(); quad.reset(); logEvent('xr session end'); });
    // On the Steam Frame, taking the headset off and on can leave a blank world with no way back
    // to the page. Log visibility so we can see what the runtime does.
    session.addEventListener('visibilitychange', () => { logEvent(`xr visibility ${session.visibilityState}`); });
    logEvent('xr session start');
  });
}
void setupVR();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---- move the table: grab the world with both grips on nothing -------------------------
// After a short hold a ghost of the table appears and follows both hands (their midpoint and
// the turn of the line between them); letting go of a grip moves the table to the ghost.

const ghost = (() => {
  const g = new THREE.Group();
  const mat = new THREE.Mesh(new THREE.PlaneGeometry(MAT.w, MAT.d).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x8fd3ff, transparent: true, opacity: 0.18, depthWrite: false }));
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(MAT.w, 0.002, MAT.d)),
    new THREE.LineBasicMaterial({ color: 0x8fd3ff }));
  const seat = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.05, 3).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x8fd3ff, transparent: true, opacity: 0.6 }));
  mat.position.set(CENTER.x, 0, CENTER.z);
  edge.position.set(CENTER.x, 0, CENTER.z);
  seat.position.set(0, 0.01, CENTER.z + MAT.d / 2 + 0.06); // points from my seat toward the table
  g.add(mat, edge, seat);
  g.visible = false;
  g.renderOrder = 5;
  return g;
})();
tableRoot.add(ghost);
const tableMove = { since: 0, active: false, m0: new THREE.Vector3(), a0: 0 };
function handsYaw(L: THREE.Vector3, R: THREE.Vector3) { return Math.atan2(-(R.z - L.z), R.x - L.x); }
function moveTable(now: number) {
  const L = ix.hands.left, R = ix.hands.right;
  const both = L.grip && R.grip && L.tracked && R.tracked && !L.held && !R.held && !menu.open;
  if (!tableMove.active) {
    if (!both || L.hover || R.hover || L.trig || R.trig) { tableMove.since = 0; return; }
    if (!tableMove.since) { tableMove.since = now; return; }
    if (now - tableMove.since < 300) return;
    tableMove.active = true;
    tableMove.m0.copy(L.tip).add(R.tip).multiplyScalar(0.5);
    tableMove.a0 = handsYaw(L.tip, R.tip);
    ghost.visible = true;
    HANDS.forEach(n => backend().haptic(n, 0.4, 40));
    logEvent('table move: ghost');
  }
  if (tableMove.active && L.grip && R.grip) {
    const m = L.tip.clone().add(R.tip).multiplyScalar(0.5);
    const d = handsYaw(L.tip, R.tip) - tableMove.a0;
    ghost.rotation.set(0, d, 0);
    ghost.position.copy(m).sub(tableMove.m0.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), d));
    return;
  }
  // A grip let go: the table jumps to the ghost (if it moved at all).
  tableMove.active = false; tableMove.since = 0; ghost.visible = false;
  if (ghost.position.length() < 0.005 && Math.abs(ghost.rotation.y) < 0.01) return;
  tableRoot.updateWorldMatrix(true, true);
  const pos = tableRoot.localToWorld(ghost.position.clone());
  userRoot.position.copy(pos);
  userRoot.rotation.set(0, userRoot.rotation.y + ghost.rotation.y, 0);
  ghost.position.set(0, 0, 0); ghost.rotation.set(0, 0, 0);
  localStorage.setItem(TABLE_KEY, JSON.stringify({ pos: userRoot.position.toArray(), yaw: userRoot.rotation.y }));
  ix.reset();
  HANDS.forEach(n => backend().haptic(n, 0.8, 120));
  logEvent('table moved');
}

// ---- frame loop: the only per-frame driver -------------------------------------------------

let last = performance.now();
let clock = 0;
// Preview Transform button: the other hand points its ray at it and pulls the trigger. That
// trigger press belongs to the button until released, so it never also draws a card.
const btnPrev: Record<HandName, boolean> = { left: false, right: false };
const btnCaptured: Record<HandName, boolean> = { left: false, right: false };
function previewButtons(input: InputFrame): InputFrame {
  let masked: InputFrame | null = null;
  for (const n of HANDS) {
    const h = ix.hands[n];
    const trig = input.hands[n].trigger;
    const down = trig && !btnPrev[n];
    btnPrev[n] = trig;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(h.aimQ);
    const hit = h.tracked && !h.held && !btnCaptured[n] ? hands.buttonHit(h.tip, dir, n) : null;
    hands.setPointer(n, hit ? h.tip : null, hit?.point, hit?.hand);
    if (down && hit) {
      btnCaptured[n] = true;
      if (ix.dispatch({ t: 'flipFace', d: hit.d, card: hit.card }).ok) {
        backend().haptic(n, 0.6, 30);
        logEvent(`transform ${hit.card}`);
      }
    }
    if (!trig) btnCaptured[n] = false;
    if (btnCaptured[n]) {
      masked ??= { ...input, hands: { ...input.hands } };
      masked.hands[n] = { ...input.hands[n], trigger: false };
    }
  }
  return masked ?? input;
}

function step(dt: number, frame?: XRFrame) {
  clock += dt * 1000;
  const input = previewButtons(menu.step(backend().read(frame), ix, dt));
  ix.step(input, dt, clock);
  netStep(input, dt);
  if (clearArmed >= 0 && !clearIsArmed()) { clearArmed = -1; menu.refresh(); }
  moveTable(clock);
  view.sync(state, ix, dt);
  sound.setListener(camera.getWorldPosition(new THREE.Vector3()), camera.getWorldQuaternion(new THREE.Quaternion()));
  hands.update(state, ix, clock, renderer.xr.isPresenting);
  debug.update(state, ix, clock, eventLog, `${Math.round(fps)} fps${renderer.xr.isPresenting ? ' xr' : ''}`, renderer.xr.isPresenting);
}

let fps = 0;
const quad = new QuadPreview(renderer);
quad.enabled = settings.quad;
quad.onEvent = msg => logEvent(msg);
renderer.setAnimationLoop((t, frame) => {
  const raw = (t - last) / 1000;
  if (raw > 0) fps = fps ? fps * 0.95 + 0.05 / raw : 1 / raw;
  const dt = Math.min(0.05, Math.max(0, raw));
  last = t;
  if (!TEST) step(dt, frame);
  hands.layersActive = quad.active;
  tableRoot.updateWorldMatrix(true, true);
  quad.update(frame, hands.layerItems(tableRoot.matrixWorld));
  renderer.render(scene, camera);
});

// ---- test API ---------------------------------------------------------------------------

function summary() {
  return {
    decklets: Object.values(state.decklets).map(d => ({
      id: d.id, kind: d.kind, n: d.cards.length, faceUp: d.faceUp, tapped: d.tapped, tabled: d.tabled, layout: d.layout.kind, w: d.layout.kind === 'grid' ? d.layout.w : 0,
      pos: d.pos.map(v => Math.round(v * 1000) / 1000), heldBy: ix.heldBy(d.id),
      top: state.defs[state.cards[d.cards[0]]?.def]?.name, order: d.cards.join(','),
      faces: d.cards.map(c => state.cards[c].face),
    })),
    hands: Object.fromEntries(HANDS.map(n => [n, { hover: ix.hands[n].hover, held: ix.hands[n].held?.d ?? null, touching: ix.hands[n].touching }])),
    session: ix.session,
    previews: ix.previews(clock),
    ops: opLog.map(o => o.t),
  };
}

interface ScriptHand { tip?: [number, number, number]; trigger?: boolean; grip?: boolean; menu?: boolean; roll?: number; yaw?: number; /** Hand pitched up about its X (deg; +: pointing up, palm toward you). */ pitch?: number; /** Grip pitched up the handle vs. aim, like Index-style controllers (deg). */ gripPitch?: number }
(window as unknown as { __deckard: unknown }).__deckard = {
  loadFixture,
  summary,
  frames(n: number, dt = 1 / 72) { for (let i = 0; i < n; i++) step(dt); renderer.render(scene, camera); return summary(); },
  /** Set a scripted hand: `tip` in table space; roll/yaw in degrees about the grip's Z/Y. */
  hand(name: HandName, s: ScriptHand) {
    const h = scriptInput.frame.hands[name];
    h.tracked = true;
    if (s.trigger !== undefined) h.trigger = s.trigger;
    if (s.grip !== undefined) h.grip = s.grip;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(s.pitch ?? 0), THREE.MathUtils.degToRad(s.yaw ?? 0), THREE.MathUtils.degToRad(s.roll ?? 0), 'YXZ'));
    q.premultiply(tableRoot.getWorldQuaternion(new THREE.Quaternion()));
    if (s.menu !== undefined) h.menu = s.menu;
    h.aimQuat.copy(q);
    h.gripQuat.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(s.gripPitch ?? 0)));
    q.copy(h.gripQuat);
    if (s.tip) {
      tableRoot.updateWorldMatrix(true, true);
      const tipW = new THREE.Vector3(...s.tip).applyMatrix4(tableRoot.matrixWorld);
      h.gripPos.copy(tipW).sub(tipOffset().applyQuaternion(q));
    }
  },
  head(pos: [number, number, number]) {
    tableRoot.updateWorldMatrix(true, true);
    scriptInput.frame.headPos.copy(new THREE.Vector3(...pos).applyMatrix4(tableRoot.matrixWorld));
    // The camera is the scripted head, so screenshots show what the player would see.
    camera.position.copy(scriptInput.frame.headPos);
    camera.lookAt(new THREE.Vector3(0, 0, -0.05).applyMatrix4(tableRoot.matrixWorld));
    scriptInput.frame.headQuat.copy(camera.quaternion);
  },
  haptics: () => scriptInput.haptics,
  /** Live XR input sources and the hand state interaction sees (use over CDP while in VR). */
  xr: () => ({ fps: Math.round(fps), presenting: renderer.xr.isPresenting, sources: xrInput.probe(), hands: Object.fromEntries(HANDS.map(n => [n, { tracked: ix.hands[n].tracked, trig: ix.hands[n].trig, grip: ix.hands[n].grip, hover: ix.hands[n].hover, held: ix.hands[n].held?.d ?? null }])), events: eventLog.slice(-20).map(e => e.msg) }),
  debug(on = true) { debug.enabled = on; menu.refresh(); },
  menu: () => ({ open: menu.open, by: menu.openedBy, settings: { ...settings }, sizes: { card: sizes.card, preview: sizes.preview } }),
  menuButton: (prefix: string) => menu.buttonPos(prefix),
  menuKey: () => menu.toggleTable(),
  sounds: () => [...sound.played],
  playSound: (k: SoundKind) => { sound.play(k, worldAt([0, 0, 0])); return (sound as unknown as { ctx: AudioContext | null }).ctx?.state ?? 'none'; },
  shownPos: (id: string) => view.shownPos(id),
  spawnDeck: (defs: CardDef[], deck: string[], x: number, faceUp: boolean) => spawnDeck(defs, deck, x, faceUp, false),
  /** RGB at fractional (u, v) of a card face's texture image (v down), for image-fit checks. */
  facePixel(key: string, face: number, large: boolean, u: number, v: number) {
    const def = state.defs[key];
    const img = tex.face(def, face, large).image as HTMLCanvasElement;
    const px = img.getContext('2d')!.getImageData(Math.floor(u * img.width), Math.floor(v * img.height), 1, 1).data;
    return [px[0], px[1], px[2]];
  },
  loadDecklist: (text?: string) => loadDeck(text ?? deckText.value),
  tune: TUNE,
  cardBias: () => cardBias.value,
  kit: () => spawnKit(),
  items: () => Object.values(state.decklets).filter(d => d.kind).map(d => ({ id: d.id, kind: d.kind, bag: d.bag, counter: d.counter, dice: d.dice?.map(x => x.v), strokes: d.note?.strokes.length, w: d.note?.w, h: d.note?.h, pos: d.pos, quat: d.quat, tabled: d.tabled, heldBy: ix.heldBy(d.id) })),
  /** Multiplayer: the mirror match (lag ms each way), a same-browser room, and the sync state. */
  mirror: (lag = 0) => toggleMirror(lag),
  localRoom: (name: string, host: boolean) => localRoom(name, host),
  hostOnline: () => { hostOnline(); return inviteUrl; },
  joinOnline: (code: string) => joinOnline(code),
  net: () => ({
    role: sync?.role ?? null, seat: mySeat(), peers: sync?.peers() ?? [], avatars: avatars.seats(), heads: avatars.heads(),
    unconfirmed: sync instanceof Guest ? sync.unconfirmed : 0,
    remoteHeld: Object.fromEntries([...remoteHeld].map(([k, v]) => [k, v.map(x => x[0])])),
    owners: Object.fromEntries(Object.values(state.decklets).filter(d => d.cards.length).map(d => [d.id, state.cards[d.cards[0]].owner ?? 0])),
    mirrorHeld: mirror ? HANDS.map(n => mirror!.ix.hands[n].held?.d ?? null) : null,
  }),
  state: () => structuredClone(state),
  dispatch: (op: Op) => ix.dispatch(op),
  physics: () => physicsReady(),
  openUrl: async (url: string) => { await openUrl(url); return { source: source.id, status: statusEl.textContent }; },
  cgsCards: async (url: string) => (await (await cgsSource(url)).cards()).slice(0, 3),
  openPack: async (src: string) => { const p = await openPack(src); return p && { name: p.name, decks: p.decks.length, keys: p.decks[0]?.keys ?? [], pieces: p.pieces.map(x => ({ key: x.def.key, foot: x.def.foot, h: x.def.h, flip: x.def.flip, count: x.count })) }; },
  openPackZip: async (b64: string) => { const p = await openPack(Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer); return p && { name: p.name, local: p.local, keys: p.decks[0]?.keys ?? [] }; },
  loads: () => ({ ...tex.loads }),
  decklet: (id: string) => structuredClone(state.decklets[id] ?? null),
  pieceDef: (key: string) => structuredClone(state.pieces?.[key] ?? null),
  /** World-space quaternion of each piece/die mesh in a dice decklet (to check looks). */
  pieceLooks: (id: string) => view.itemMeshes(id).map(m => (m.children[0] ?? m).getWorldQuaternion(new THREE.Quaternion()).toArray().map(v => Math.round(v * 1000) / 1000)),
  restMismatch: () => restMismatch(),
  tablePose: () => ({ pos: userRoot.position.toArray(), yaw: userRoot.rotation.y, ghost: ghost.visible ? { pos: ghost.position.toArray(), yaw: ghost.rotation.y } : null }),
  stroke: () => ix.stroke,
  transformButton: (hand: HandName) => hands.buttonPos(hand)?.toArray() ?? null,
  setCardFilter(ss: boolean, bias: number) { cardSS.value = ss ? 1 : 0; cardBias.value = bias; },
  /** Table-space normal (+Z) and up (+Y) of the decklet a hand holds. */
  heldAxes(name: HandName) {
    const d = state.decklets[ix.hands[name].held?.d ?? ''];
    if (!d) return null;
    const q = new THREE.Quaternion(...d.quat);
    const h = ix.hands[name];
    const fwd = (q: THREE.Quaternion) => new THREE.Vector3(0, 0, -1).applyQuaternion(q).toArray().map(v => Math.round(v * 100) / 100);
    return { head: ix.headP.toArray(), front: new THREE.Vector3(0, 0, d.faceUp ? 1 : -1).applyQuaternion(q).toArray(), faceUp: d.faceUp, normal: new THREE.Vector3(0, 0, 1).applyQuaternion(q).toArray(), up: new THREE.Vector3(0, 1, 0).applyQuaternion(q).toArray(), gripFwd: fwd(h.gripQ), aimFwd: fwd(h.aimQ), upright: !!ix.hands[name].held?.upright };
  },
  /** A decklet's local axes in table space. */
  axes(id: string) {
    const q = new THREE.Quaternion(...state.decklets[id].quat);
    return { x: new THREE.Vector3(1, 0, 0).applyQuaternion(q).toArray(), y: new THREE.Vector3(0, 1, 0).applyQuaternion(q).toArray(), z: new THREE.Vector3(0, 0, 1).applyQuaternion(q).toArray() };
  },
  /** Table-space center of grid cell i, or the decklet center. */
  cellPos(id: string, i = -1) {
    const d = state.decklets[id];
    const c = i >= 0 ? deckletCells(d)[i] : { x: 0, y: 0 };
    return new THREE.Vector3(c.x, c.y, Math.max(i, 0) * GRID_DZ).applyMatrix4(deckletMatrix(d)).toArray();
  },
};

const joinCode = /^#join=(.+)$/.exec(location.hash)?.[1];
if (TEST) {
  (window as unknown as { __deckard: { head(p: number[]): void } }).__deckard.head([0, 0.45, 0.45]);
} else if (joinCode) {
  joinOnline(joinCode);
} else if (params.has('room') && !params.has('host')) {
  localRoom(params.get('room')!, false);
} else if (params.has('pack') || params.has('game')) {
  void openUrl(params.get('pack') ?? params.get('game')!);
} else if (!restore()) {
  if (params.has('offline')) loadFixture();
  else void loadDeck(deckText.value);
}
if (!TEST && params.has('room') && params.has('host')) localRoom(params.get('room')!, true);
if (!TEST && params.has('mirror')) toggleMirror();
document.getElementById('hostOnline')!.addEventListener('click', hostOnline);
document.getElementById('mirror')!.addEventListener('click', () => toggleMirror());
updateNetPanel();
