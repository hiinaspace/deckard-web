import * as THREE from 'three';
import { floorMaterial } from './surfaces';
import { QuadPreview } from './xrlayer';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { cardBias, cardSS, fixtureDecks, parseDeck, resolveDeck, SAMPLE_DECK, Textures } from './cards';
import { MAT, setCardScale } from './dims';
import { FlatInput } from './flat';
import { HANDS, ScriptInput, XRInput, type HandName, type InputBackend, type InputFrame } from './input';
import { deckletCells, deckletMatrix, Interaction, TABLE_BASE_Q, tabledFacing } from './interaction';
import { GRID_DZ } from './dims';
import { emptyTable, type CardDef, type Op, type TableState, type Quat4 } from './table';
import { tipOffset, TUNE } from './tune';
import { HandsView, TableView } from './view';
import { DebugView, type LogEntry } from './debug';
import { WristMenu } from './menu';
import { Sound, type SoundKind } from './sound';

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
scene.add(view.root);
const tableRoot = view.root;

function loadTablePose() {
  try {
    const p = JSON.parse(localStorage.getItem(TABLE_KEY) ?? 'null');
    if (p && !TEST) { tableRoot.position.fromArray(p.pos); tableRoot.rotation.y = p.yaw; return; }
  } catch { /* default */ }
  tableRoot.position.set(0, 0.76, -0.4);
}
loadTablePose();

camera.position.copy(tableRoot.position).add(new THREE.Vector3(0, 0.55, 0.44));
camera.lookAt(tableRoot.position.clone().add(new THREE.Vector3(0, 0, -0.02)));

// ---- state ------------------------------------------------------------------------------

let state: TableState = emptyTable(TEST ? 1234 : undefined);
const xrInput = new XRInput(renderer);
const flatInput = new FlatInput(camera, renderer.domElement, tableRoot);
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
  {
    label: () => (clearIsArmed() ? 'Press again to clear' : 'Clear table'),
    act: () => {
      if (clearIsArmed()) { clearArmed = -1; newTable(); if (!TEST) spawnKit(); status('Empty table.'); } else clearArmed = clock;
      menu.refresh();
    },
  },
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
menu.hint = 'Move the table: hold both grips and triggers 1.5 s';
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
  if (!TEST) { clearTimeout(saveTimer); saveTimer = window.setTimeout(() => localStorage.setItem(SAVE_KEY, JSON.stringify(state)), 300); }
};
const eventLog: LogEntry[] = [];
function logEvent(msg: string) { eventSound(msg); eventLog.push({ t: clock, msg }); if (eventLog.length > 200) eventLog.shift(); console.debug('event', msg); }
ix.onEvent = logEvent;
ix.onThrow = (id, from) => view.throwFrom(id, from);
menu.onEvent = logEvent;

function setState(s: TableState) {
  state = s;
  ix.state = s;
  ix.reset();
}

const tabledQ = () => [TABLE_BASE_Q.x, TABLE_BASE_Q.y, TABLE_BASE_Q.z, TABLE_BASE_Q.w] as [number, number, number, number];

function spawnDeck(defs: CardDef[], deck: string[], x: number, faceUp: boolean, shuffle: boolean) {
  tex.preload(defs);
  return ix.dispatch({ t: 'spawn', defs, deck, faceUp, shuffle, pos: [x, 0.0002, 0.04], quat: tabledQ(), tabled: true });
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
/** Where the player sits, table-local (the flat camera's spot): kit items face it. */
const SEAT = { x: 0, z: 0.44 };
function spawnKit() {
  const facingSeat = (x: number, z: number) => { const q = tabledFacing({ x, z }, SEAT); return [q.x, q.y, q.z, q.w] as Quat4; };
  if (!Object.values(state.decklets).some(d => d.kind === 'bag')) {
    (['counter', 'dice', 'note'] as const).forEach((bag, i) =>
      ix.dispatch({ t: 'spawnItem', kind: 'bag', bag, pos: [MAT.w / 2 + 0.1, 0.0002, -0.1 + i * 0.085], quat: facingSeat(MAT.w / 2 + 0.1, -0.1 + i * 0.085), tabled: true }));
  }
  if (!Object.values(state.decklets).some(d => d.kind === 'counter')) {
    ix.dispatch({ t: 'spawnItem', kind: 'counter', counter: 20, pos: [-MAT.w / 2 - 0.07, 0.0002, 0.12], quat: facingSeat(-MAT.w / 2 - 0.07, 0.12), tabled: true });
  }
}

function loadFixture() {
  newTable();
  const fx = fixtureDecks();
  spawnDeck(fx.defs, fx.library, MAT.w / 2 - 0.08, false, true);
  spawnDeck([], fx.pile, -MAT.w / 2 + 0.08, true, false);
  if (!TEST) spawnKit();
  status('Loaded the offline fixture: a face-down library (right) and a face-up pile (left).');
}

async function loadDeck(text: string) {
  const lines = parseDeck(text);
  if (!lines.length) { status('No cards in that list.'); return; }
  try {
    const { defs, deck, missing } = await resolveDeck(lines, status);
    if (!deck.length) { status(`Nothing found. Missing: ${missing.join(', ')}`); return; }
    newTable();
    spawnKit();
    spawnDeck(defs, deck, MAT.w / 2 - 0.08, false, true);
    status(`Loaded ${deck.length} cards${missing.length ? `; not found: ${missing.join(', ')}` : ''}. Library is face-down on the right.`);
  } catch (error) {
    status(`Deck load failed: ${error}`);
  }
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
document.getElementById('clear')!.addEventListener('click', () => { newTable(); if (!TEST) spawnKit(); status('Empty table.'); });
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
  seat.position.set(0, 0.01, MAT.d / 2 + 0.06); // points from the seat toward the table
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
  tableRoot.updateMatrixWorld();
  const pos = tableRoot.localToWorld(ghost.position.clone());
  tableRoot.position.copy(pos);
  tableRoot.rotation.set(0, tableRoot.rotation.y + ghost.rotation.y, 0);
  ghost.position.set(0, 0, 0); ghost.rotation.set(0, 0, 0);
  localStorage.setItem(TABLE_KEY, JSON.stringify({ pos: tableRoot.position.toArray(), yaw: tableRoot.rotation.y }));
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
  tableRoot.updateMatrixWorld();
  quad.update(frame, hands.layerItems(tableRoot.matrixWorld));
  renderer.render(scene, camera);
});

// ---- test API ---------------------------------------------------------------------------

function summary() {
  return {
    decklets: Object.values(state.decklets).map(d => ({
      id: d.id, n: d.cards.length, faceUp: d.faceUp, tapped: d.tapped, tabled: d.tabled, layout: d.layout.kind, w: d.layout.kind === 'grid' ? d.layout.w : 0,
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
    q.premultiply(tableRoot.quaternion);
    if (s.menu !== undefined) h.menu = s.menu;
    h.aimQuat.copy(q);
    h.gripQuat.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(s.gripPitch ?? 0)));
    q.copy(h.gripQuat);
    if (s.tip) {
      tableRoot.updateMatrixWorld();
      const tipW = new THREE.Vector3(...s.tip).applyMatrix4(tableRoot.matrixWorld);
      h.gripPos.copy(tipW).sub(tipOffset().applyQuaternion(q));
    }
  },
  head(pos: [number, number, number]) {
    tableRoot.updateMatrixWorld();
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
  tablePose: () => ({ pos: tableRoot.position.toArray(), yaw: tableRoot.rotation.y, ghost: ghost.visible ? { pos: ghost.position.toArray(), yaw: ghost.rotation.y } : null }),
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

if (TEST) {
  (window as unknown as { __deckard: { head(p: number[]): void } }).__deckard.head([0, 0.45, 0.45]);
} else if (!restore()) {
  if (params.has('offline')) loadFixture();
  else void loadDeck(deckText.value);
}
