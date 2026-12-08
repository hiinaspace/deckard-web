import * as THREE from 'three';
import { HANDS, type HandName, type InputFrame } from './input';
import type { Interaction } from './interaction';

// Wrist menu. In VR the menu button (X/Y or A/B) on one controller opens it above that hand,
// facing the head; the other hand's fingertip points at a button and the trigger presses it.
// A trigger press that starts on a button is kept from the table, so it never also draws a card.
// On desktop, M lays the same menu flat on the near edge of the table for the mouse hand.

export interface MenuItem {
  label: () => string;
  act: () => void;
  /** Width in columns (of 2). */
  span?: 1 | 2;
  dim?: () => boolean;
}

const W = 0.17, H = 0.269; // panel size in metres
const CW = 544, CH = 860; // canvas pixels (3.2 px/mm)
const PAD = 18, ROW = 72, GAP = 10, TITLE = 64;

interface Btn { item: MenuItem; x: number; y: number; w: number; h: number }

export class WristMenu {
  readonly group = new THREE.Group();
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private btns: Btn[] = [];
  private anchor: HandName | 'table' | null = null;
  private prevMenu: Record<HandName, boolean> = { left: false, right: false };
  private prevTrig: Record<HandName, boolean> = { left: false, right: false };
  /** A hand whose current trigger press began on the menu. */
  private captured: Record<HandName, boolean> = { left: false, right: false };
  private hover: Record<HandName, number> = { left: -1, right: -1 };
  private dirty = true;
  private placed = false;
  hint = '';
  private statusText = '';
  onHaptic: (h: HandName, amp: number, ms: number) => void = () => {};
  onEvent: (msg: string) => void = () => {};

  constructor(private items: MenuItem[]) {
    this.canvas.width = CW; this.canvas.height = CH;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 8;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, toneMapped: false }));
    mesh.renderOrder = 20;
    this.group.add(mesh);
    this.group.visible = false;
    this.layout();
  }

  get open() { return this.anchor !== null; }
  get openedBy() { return this.anchor; }

  toggleTable() {
    if (this.anchor === 'table') this.close(); else this.openAt('table');
  }

  close() {
    if (!this.anchor) return;
    this.anchor = null;
    this.group.visible = false;
    this.onEvent('menu closed');
  }

  private openAt(a: HandName | 'table') {
    this.anchor = a;
    this.placed = false;
    this.group.visible = true;
    this.dirty = true;
    this.onEvent(`menu opened (${a})`);
  }

  private layout() {
    this.btns = [];
    const cw = (CW - PAD * 2 - GAP) / 2;
    let col = 0, y = TITLE;
    for (const item of this.items) {
      const span = item.span ?? 1;
      if (col + span > 2) { col = 0; y += ROW + GAP; }
      this.btns.push({ item, x: PAD + col * (cw + GAP), y, w: span === 2 ? cw * 2 + GAP : cw, h: ROW });
      col += span;
      if (col >= 2) { col = 0; y += ROW + GAP; }
    }
  }

  /** Pointing hands for the current anchor: the other hand in VR, either hand on the table. */
  private pointers(): HandName[] {
    if (this.anchor === 'table') return [...HANDS];
    if (this.anchor === 'left') return ['right'];
    if (this.anchor === 'right') return ['left'];
    return [];
  }

  /**
   * Runs before the table interaction: handles the menu button, hit-tests the pointing
   * fingertips and returns the input with any menu press masked out.
   */
  step(input: InputFrame, ix: Interaction, dt: number): InputFrame {
    for (const n of HANDS) {
      const m = input.hands[n].menu && input.hands[n].tracked;
      if (m && !this.prevMenu[n]) {
        if (this.anchor === n) this.close(); else this.openAt(n);
      }
      this.prevMenu[n] = m;
    }
    if (this.anchor) this.place(ix, dt);
    let masked: InputFrame | null = null;
    for (const n of HANDS) {
      const trig = input.hands[n].trigger;
      const down = trig && !this.prevTrig[n];
      this.prevTrig[n] = trig;
      const hv = this.anchor && this.pointers().includes(n) ? this.hit(ix.hands[n].tip) : -1;
      if (hv !== this.hover[n]) {
        if (hv >= 0) this.onHaptic(n, 0.15, 12);
        this.hover[n] = hv; this.dirty = true;
      }
      if (down && hv >= 0) {
        this.captured[n] = true;
        const b = this.btns[hv];
        if (!b.item.dim?.()) {
          this.onHaptic(n, 0.6, 30);
          this.onEvent(`menu: ${b.item.label()}`);
          b.item.act();
        }
        this.dirty = true;
      }
      if (!trig) this.captured[n] = false;
      if (this.captured[n]) {
        masked ??= { ...input, hands: { ...input.hands } };
        masked.hands[n] = { ...input.hands[n], trigger: false };
      }
    }
    if (this.anchor && this.dirty) { this.dirty = false; this.draw(); }
    return masked ?? input;
  }

  private place(ix: Interaction, dt: number) {
    const g = this.group;
    if (this.anchor === 'table') {
      g.position.set(0, 0.003, 0.16);
      g.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
      g.scale.setScalar(1.5);
      return;
    }
    const h = ix.hands[this.anchor!];
    g.scale.setScalar(1);
    // Hold still while the other hand is on a button, so it can't drift out from under the finger.
    const pointing = this.pointers().some(n => this.hover[n] >= 0 || this.captured[n]);
    if (pointing && this.placed) return;
    const target = h.tip.clone().add(new THREE.Vector3(0, 0.14, 0));
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(ix.headP, target, new THREE.Vector3(0, 1, 0)));
    if (!this.placed) { g.position.copy(target); g.quaternion.copy(q); this.placed = true; return; }
    const a = 1 - Math.exp(-dt * 14);
    g.position.lerp(target, a);
    g.quaternion.slerp(q, a);
  }

  /** Index of the button under a table-space fingertip, or -1. */
  private hit(tip: THREE.Vector3): number {
    const g = this.group;
    const s = g.scale.x;
    const local = tip.clone().sub(g.position).applyQuaternion(g.quaternion.clone().invert()).divideScalar(s);
    if (local.z > 0.04 || local.z < -0.025) return -1;
    const px = (local.x / W + 0.5) * CW, py = (0.5 - local.y / H) * CH;
    return this.btns.findIndex(b => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
  }

  private draw() {
    const g = this.ctx;
    g.clearRect(0, 0, CW, CH);
    g.fillStyle = '#1b1f27f0'; g.beginPath(); g.roundRect(0, 0, CW, CH, 28); g.fill();
    g.strokeStyle = '#4d5668'; g.lineWidth = 3; g.stroke();
    g.fillStyle = '#e8e6e1'; g.font = '600 34px system-ui, sans-serif'; g.textBaseline = 'middle';
    g.fillText('Deckard', PAD + 6, TITLE / 2 + 2);
    const hovered = new Set(HANDS.map(n => this.hover[n]));
    this.btns.forEach((b, i) => {
      const dim = b.item.dim?.() ?? false;
      g.fillStyle = hovered.has(i) && !dim ? '#4f6f99' : '#323947';
      g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 14); g.fill();
      g.fillStyle = dim ? '#7b8290' : '#eef0f3';
      g.font = '28px system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillText(b.item.label(), b.x + b.w / 2, b.y + b.h / 2 + 1, b.w - 16);
      g.textAlign = 'left';
    });
    const last = this.btns[this.btns.length - 1];
    let y = last.y + last.h + 30;
    g.font = '22px system-ui, sans-serif';
    if (this.hint) { g.fillStyle = '#9aa3b2'; g.fillText(this.hint, PAD + 4, y, CW - PAD * 2); y += 34; }
    // Status (deck loading and the like), wrapped to the panel.
    g.fillStyle = '#c9d4b8';
    let line = '';
    for (const w of this.statusText.split(' ')) {
      if (g.measureText(line + w).width > CW - PAD * 2 - 8 && line) { g.fillText(line, PAD + 4, y); y += 28; line = ''; if (y > CH - 14) break; }
      line += w + ' ';
    }
    if (line && y <= CH - 14) g.fillText(line, PAD + 4, y);
    this.tex.needsUpdate = true;
  }

  set status(s: string) { this.statusText = s; this.dirty = true; }

  /** Redraw on the next step (labels changed). */
  refresh() { this.dirty = true; }

  /** Test hook: table-space centre of the button whose label starts with `prefix`. */
  buttonPos(prefix: string): [number, number, number] | null {
    const b = this.btns.find(b => b.item.label().startsWith(prefix));
    if (!b) return null;
    const lx = ((b.x + b.w / 2) / CW - 0.5) * W, ly = (0.5 - (b.y + b.h / 2) / CH) * H;
    this.group.updateMatrix();
    return new THREE.Vector3(lx, ly, 0).applyMatrix4(this.group.matrix).toArray();
  }
}
