import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BAG, COUNTER_R, COUNTER_T, DIE, diePos } from './items';
import type { Decklet, PieceDef } from './table';
import { pieceObject } from './pieces';

// Meshes for bags, counters, dice and notecards. Each decklet is drawn in its local frame
// (+Z is its top face), like the card nodes in view.ts.

function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ---- dice ----------------------------------------------------------------------------

/** Box face order in three: +X, -X, +Y, -Y, +Z, -Z. Opposite faces sum to 7. */
const FACE_VALUES = [2, 5, 3, 4, 1, 6];
const PIPS: Record<number, [number, number][]> = {
  1: [[0.5, 0.5]],
  2: [[0.27, 0.27], [0.73, 0.73]],
  3: [[0.25, 0.25], [0.5, 0.5], [0.75, 0.75]],
  4: [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]],
  5: [[0.25, 0.25], [0.75, 0.25], [0.5, 0.5], [0.25, 0.75], [0.75, 0.75]],
  6: [[0.28, 0.24], [0.72, 0.24], [0.28, 0.5], [0.72, 0.5], [0.28, 0.76], [0.72, 0.76]],
};
let dieMats: THREE.Material[] | null = null;
let dieGeo: THREE.BufferGeometry | null = null;
function dieAssets() {
  dieMats ??= FACE_VALUES.map(v => new THREE.MeshStandardMaterial({
    roughness: 0.35,
    map: canvasTex(128, 128, g => {
      g.fillStyle = '#f3efe6'; g.fillRect(0, 0, 128, 128);
      g.fillStyle = v === 1 ? '#b3202a' : '#1b1b22';
      for (const [x, y] of PIPS[v]) { g.beginPath(); g.arc(x * 128, y * 128, v === 1 ? 17 : 12, 0, Math.PI * 2); g.fill(); }
    }),
  }));
  dieGeo ??= new RoundedBoxGeometry(DIE, DIE, DIE, 3, DIE * 0.16);
  return { mats: dieMats, geo: dieGeo };
}

/** Local rotation that puts face `v` on +Z, then `yaw` about Z. */
export function dieQuat(v: number, yaw: number) {
  const base = new THREE.Quaternion();
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
  switch (v) {
    case 2: base.setFromAxisAngle(Y, -Math.PI / 2); break;
    case 5: base.setFromAxisAngle(Y, Math.PI / 2); break;
    case 3: base.setFromAxisAngle(X, Math.PI / 2); break;
    case 4: base.setFromAxisAngle(X, -Math.PI / 2); break;
    case 6: base.setFromAxisAngle(X, Math.PI); break;
  }
  return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), yaw).multiply(base);
}

// ---- counters ------------------------------------------------------------------------

const counterTex = new Map<number, THREE.Texture>();
function counterFace(v: number) {
  let t = counterTex.get(v);
  if (!t) {
    t = canvasTex(256, 256, g => {
      g.fillStyle = '#7a1f2b'; g.fillRect(0, 0, 256, 256);
      g.strokeStyle = '#e8c46a'; g.lineWidth = 10; g.beginPath(); g.arc(128, 128, 112, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#fff6e5'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const s = String(v);
      g.font = `bold ${s.length >= 3 ? 104 : 140}px system-ui, sans-serif`;
      g.fillText(s, 128, 136);
    });
    counterTex.set(v, t);
  }
  return t;
}
const COUNTER_SIDE = new THREE.MeshStandardMaterial({ color: 0x5d1620, roughness: 0.5 });

// ---- bags ----------------------------------------------------------------------------

const BAG_LABEL: Record<string, [string, string]> = { counter: ['Counters', '#7a1f2b'], dice: ['Dice', '#24466b'], note: ['Notes', '#6b5a24'] };
const bagTex = new Map<string, THREE.Texture>();
function bagFace(kind: string) {
  let t = bagTex.get(kind);
  if (!t) {
    const [label, color] = BAG_LABEL[kind] ?? [kind, '#333'];
    t = canvasTex(340, 260, g => {
      g.fillStyle = '#2a2420'; g.fillRect(0, 0, 340, 260);
      g.fillStyle = color; g.beginPath(); g.roundRect(14, 14, 312, 232, 26); g.fill();
      g.fillStyle = '#fff6e5'; g.font = '600 64px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, 170, 92);
      g.font = '28px system-ui, sans-serif'; g.fillStyle = '#f0e2c0';
      g.fillText('trigger: take one', 170, 172);
      g.fillText('drop here: put back', 170, 208);
    });
    bagTex.set(kind, t);
  }
  return t;
}
const BAG_SIDE = new THREE.MeshStandardMaterial({ color: 0x3a2f28, roughness: 0.8 });

// ---- notes ---------------------------------------------------------------------------

const PAPER = new THREE.MeshStandardMaterial({ color: 0xf1ece0, roughness: 0.9 });
const INK = '#1c2747';
/** Stroke width on the card, as in Udon (2.5 mm). */
export const NOTE_LINE_M = 0.0025;

function noteTexture(d: Decklet) {
  const { w, h, strokes } = d.note!;
  const ppm = Math.min(4000, 2048 / Math.max(w, h));
  const cw = Math.max(64, Math.round(w * ppm)), ch = Math.max(64, Math.round(h * ppm));
  return canvasTex(cw, ch, g => {
    g.fillStyle = '#f6f1e4'; g.fillRect(0, 0, cw, ch);
    g.strokeStyle = '#d8cfb8'; g.lineWidth = Math.max(2, ppm * 0.0008);
    g.strokeRect(g.lineWidth, g.lineWidth, cw - 2 * g.lineWidth, ch - 2 * g.lineWidth);
    g.strokeStyle = INK; g.lineCap = 'round'; g.lineJoin = 'round';
    g.lineWidth = NOTE_LINE_M * ppm;
    for (const s of strokes) {
      g.beginPath();
      for (let i = 0; i < s.length; i += 2) {
        const x = s[i] / 10000 * cw, y = s[i + 1] / 10000 * ch;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }
  });
}

// ---- build ---------------------------------------------------------------------------

export interface ItemNode { group: THREE.Group; dice: THREE.Object3D[]; dispose: () => void }

/** `piece`: the def for a group of pack pieces (else they're d6s). */
export function buildItem(d: Decklet, piece?: PieceDef): ItemNode {
  const group = new THREE.Group();
  const dice: THREE.Object3D[] = [];
  let dispose = () => {};
  switch (d.kind) {
    case 'dice': {
      if (d.piece && piece) {
        d.dice!.forEach((x, i) => {
          const m = pieceObject(piece, x.v, x.yaw);
          const s = diePos(d, i);
          m.position.set(s.x, s.y, 0);
          group.add(m); dice.push(m);
        });
        break;
      }
      const { mats, geo } = dieAssets();
      d.dice!.forEach((x, i) => {
        const m = new THREE.Mesh(geo, mats);
        const s = diePos(d, i);
        m.position.set(s.x, s.y, DIE / 2);
        m.quaternion.copy(dieQuat(x.v, x.yaw));
        group.add(m); dice.push(m);
      });
      break;
    }
    case 'counter': {
      const top = new THREE.MeshStandardMaterial({ map: counterFace(d.counter ?? 0), roughness: 0.45 });
      const m = new THREE.Mesh(new THREE.CylinderGeometry(COUNTER_R, COUNTER_R, COUNTER_T, 40), [COUNTER_SIDE, top, top]);
      // Cap on +Z; the cylinder cap's UVs run sideways, so turn 90° about the cap to read upright.
      m.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
      m.position.z = COUNTER_T / 2;
      group.add(m);
      dispose = () => { m.geometry.dispose(); top.dispose(); };
      break;
    }
    case 'bag': {
      const top = new THREE.MeshStandardMaterial({ map: bagFace(d.bag!), roughness: 0.7 });
      const m = new THREE.Mesh(new THREE.BoxGeometry(BAG.w, BAG.h, BAG.t), [BAG_SIDE, BAG_SIDE, BAG_SIDE, BAG_SIDE, top, BAG_SIDE]);
      m.position.z = BAG.t / 2;
      group.add(m);
      dispose = () => { m.geometry.dispose(); top.dispose(); };
      break;
    }
    case 'note': {
      const { w, h } = d.note!;
      const tex = noteTexture(d);
      const front = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      const geo = new THREE.PlaneGeometry(w, h);
      const f = new THREE.Mesh(geo, front);
      const b = new THREE.Mesh(geo, PAPER);
      // The front (strokes) is on +Z when face-up, on -Z (seen mirrored back) when face-down.
      f.position.z = d.faceUp ? 0.0004 : 0.0002;
      b.position.z = d.faceUp ? 0.0002 : 0.0004;
      if (d.faceUp) b.rotation.y = Math.PI; else f.rotation.y = Math.PI;
      group.add(f, b);
      dispose = () => { geo.dispose(); tex.dispose(); front.dispose(); };
      break;
    }
  }
  return { group, dice, dispose };
}
