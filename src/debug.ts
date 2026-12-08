import * as THREE from 'three';
import { HANDS, type HandName } from './input';
import type { HandRt, Interaction } from './interaction';
import { TUNE } from './tune';
import type { TableState } from './table';

// In-world debug view: a log panel above the far edge of the table (live hand and spread state,
// recent events) and gizmos (grip and aim axes per controller, axes on held cards, and a line
// between the fingertips colored by the two-hand spread state). Toggle: ?debug, the VR menu,
// or G on desktop.

export interface LogEntry { t: number; msg: string }

const AXIS_COLORS = [0xff4040, 0x40ff40, 0x4080ff];

function axesGeometry(n: number) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
  const col = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    const c = new THREE.Color(AXIS_COLORS[i % 3]);
    if (Math.floor(i / 3) % 2 === 1) c.multiplyScalar(0.55); // second set (grip) dimmer than aim
    col.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class DebugView {
  readonly group = new THREE.Group();
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private handAxes: Record<HandName, THREE.LineSegments>;
  private heldAxes: Record<HandName, THREE.LineSegments>;
  private sepLine: THREE.Line;
  private lastDraw = -1e9;
  private panel: THREE.Mesh;
  /** One label per decklet: id, count, which way up, layout, on the table or in the air, holder. */
  private tags = new Map<string, { sprite: THREE.Sprite; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; text: string }>();

  constructor() {
    this.group.visible = false;
    this.canvas.width = 1024; this.canvas.height = 640;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    const panel = this.panel = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.35), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, toneMapped: false }));
    panel.position.set(0, 0.32, -0.42);
    panel.rotation.x = -0.25;
    this.group.add(panel);
    const lines = (n: number) => {
      const l = new THREE.LineSegments(axesGeometry(n), new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }));
      l.renderOrder = 30; l.frustumCulled = false;
      this.group.add(l);
      return l;
    };
    this.handAxes = { left: lines(6), right: lines(6) };
    this.heldAxes = { left: lines(3), right: lines(3) };
    this.sepLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0x888888, depthTest: false, transparent: true }));
    this.sepLine.renderOrder = 30; this.sepLine.frustumCulled = false;
    this.group.add(this.sepLine);
  }

  get enabled() { return this.group.visible; }
  set enabled(v: boolean) { this.group.visible = v; this.lastDraw = -1e9; }

  update(state: TableState, ix: Interaction, now: number, log: LogEntry[], extra: string, xr = true) {
    if (!this.group.visible) return;
    // Off-headset the camera looks down at the table, so drop the panel into its view.
    this.panel.position.y = xr ? 0.32 : 0.13;
    for (const n of HANDS) this.updateHand(state, ix.hands[n], n);
    this.updateSep(ix);
    const redraw = now - this.lastDraw > 100;
    this.updateTags(state, ix, redraw);
    if (redraw) { this.lastDraw = now; this.draw(state, ix, now, log, extra); }
  }

  private updateTags(state: TableState, ix: Interaction, redraw: boolean) {
    for (const [id, t] of this.tags) {
      if (!state.decklets[id]) { this.group.remove(t.sprite); t.tex.dispose(); (t.sprite.material as THREE.Material).dispose(); this.tags.delete(id); }
    }
    for (const d of Object.values(state.decklets)) {
      let t = this.tags.get(d.id);
      if (!t) {
        const c = document.createElement('canvas'); c.width = 512; c.height = 96;
        const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false }));
        sprite.scale.set(0.16, 0.03, 1); sprite.renderOrder = 31;
        this.group.add(sprite);
        t = { sprite, ctx: c.getContext('2d')!, tex, text: '' };
        this.tags.set(d.id, t);
      }
      // Float above the deck's centre (grids: above the middle of the spread).
      t.sprite.position.set(d.pos[0], d.pos[1] + 0.05, d.pos[2]);
      if (!redraw) continue;
      const by = ix.heldBy(d.id);
      const text = `${d.id} ×${d.cards.length} ${d.faceUp ? 'face-up' : 'face-DOWN'} ${d.layout.kind}${d.tapped ? ' tapped' : ''} ${d.tabled ? 'table' : 'air'}${by ? ` held:${by}` : ''}`;
      if (text === t.text) continue;
      t.text = text;
      const g = t.ctx;
      g.clearRect(0, 0, 512, 96);
      g.fillStyle = '#0b0d12d0'; g.beginPath(); g.roundRect(0, 8, 512, 80, 16); g.fill();
      g.font = '30px ui-monospace, monospace'; g.textBaseline = 'middle';
      g.fillStyle = d.faceUp ? '#cfe8c0' : '#f0b0a0';
      g.fillText(text, 14, 49, 484);
      t.tex.needsUpdate = true;
    }
  }

  private setAxes(seg: THREE.LineSegments, base: number, p: THREE.Vector3, q: THREE.Quaternion, len: number) {
    const pos = seg.geometry.attributes.position as THREE.BufferAttribute;
    const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1)];
    axes.forEach((a, i) => {
      const e = a.applyQuaternion(q).multiplyScalar(len).add(p);
      pos.setXYZ((base + i) * 2, p.x, p.y, p.z);
      pos.setXYZ((base + i) * 2 + 1, e.x, e.y, e.z);
    });
    pos.needsUpdate = true;
  }

  private updateHand(state: TableState, h: HandRt, n: HandName) {
    const a = this.handAxes[n];
    a.visible = h.tracked;
    if (h.tracked) {
      // Aim axes from the fingertip (bright, long), grip axes from the grip origin (dim, short).
      // Red +X, green +Y, blue -Z (forward).
      this.setAxes(a, 0, h.tip, h.aimQ, 0.06);
      this.setAxes(a, 3, h.gripP, h.gripQ, 0.035);
    }
    const d = h.held ? state.decklets[h.held.d] : undefined;
    const ha = this.heldAxes[n];
    ha.visible = !!d;
    if (d) {
      // Card axes: red +X, green +Y (card up), blue along -Z (so the blue line points out of the back).
      this.setAxes(ha, 0, new THREE.Vector3(...d.pos), new THREE.Quaternion(...d.quat), 0.05);
    }
  }

  private updateSep(ix: Interaction) {
    const s = ix.session;
    this.sepLine.visible = !!s;
    if (!s) return;
    const L = ix.hands.left.tip, R = ix.hands.right.tip;
    const pos = this.sepLine.geometry.attributes.position as THREE.BufferAttribute;
    pos.setXYZ(0, L.x, L.y, L.z); pos.setXYZ(1, R.x, R.y, R.z); pos.needsUpdate = true;
    (this.sepLine.material as THREE.LineBasicMaterial).color.set(s.committed ? 0x40ff60 : s.grid ? 0xffd040 : 0x9090a0);
  }

  private draw(state: TableState, ix: Interaction, now: number, log: LogEntry[], extra: string) {
    const g = this.ctx;
    g.clearRect(0, 0, 1024, 640);
    g.fillStyle = '#0b0d12e0'; g.beginPath(); g.roundRect(0, 0, 1024, 640, 24); g.fill();
    g.font = '26px ui-monospace, monospace';
    let y = 40;
    const line = (s: string, color = '#d8dde6') => { g.fillStyle = color; g.fillText(s, 20, y); y += 32; };
    line(`debug  ${extra}`, '#9cc');
    for (const n of HANDS) {
      const h = ix.hands[n];
      const hv = h.hover ? `${h.hover.d}${h.hover.cell >= 0 ? `#${h.hover.cell}` : `/${h.hover.face}`}` : '-';
      const held = h.held ? `${h.held.d}/${h.held.mode}${h.held.upright ? '/upright' : ''}` : '-';
      line(`${n[0].toUpperCase()} ${h.tracked ? '' : '(lost) '}trig:${h.trig ? 1 : 0} grip:${h.grip ? 1 : 0} hover:${hv} held:${held}${h.touching ? ' touch' : ''}`, n === 'left' ? '#7fd8f5' : '#fbb06a');
    }
    const s = ix.session;
    if (s) {
      const d = state.decklets[s.d];
      const sep = ix.hands.left.tip.distanceTo(ix.hands.right.tip);
      const st = s.committed ? 'SPREAD' : s.grid ? 'fanning (snaps back)' : 'stack';
      line(`two-hand ${s.d} (${d?.cards.length ?? '?'}${d?.faceUp ? '' : ', face-down'}): ${st}`, '#e8e070');
      line(`  sep ${sep.toFixed(3)}  start ${s.sep0.toFixed(3)}  pull ${(sep - s.sep0).toFixed(3)}`, '#e8e070');
      line(`  fan at +${TUNE.spreadStartM}  hold at +${TUNE.spreadCommitM}  collapse < ${TUNE.collapseM}`, '#a8a070');
    } else {
      line('two-hand: -', '#777'); y += 64;
    }
    y += 8;
    for (const e of log.slice(-11)) line(`${((e.t - now) / 1000).toFixed(1).padStart(6)}s  ${e.msg}`.slice(0, 64), '#b9c2cf');
    this.tex.needsUpdate = true;
  }
}
