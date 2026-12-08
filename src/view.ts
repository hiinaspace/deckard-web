import * as THREE from 'three';
import type { Textures } from './cards';
import { CARD_H, CARD_T, CARD_W, GRID_DZ, MAT, TABLE } from './dims';
import { HANDS, type HandName } from './input';
import { deckletCells, deckletExtents, TAP_Q, type HandRt, type Interaction } from './interaction';
import { TUNE } from './tune';
import type { Decklet, TableState } from './table';

// Rendering is concrete: a stack is a box plus two face quads, a grid is one two-sided quad per
// card laid out on the CPU. Nodes rebuild when a decklet's rev changes.

const HAND_COLOR: Record<HandName, number> = { left: 0x4cc9f0, right: 0xf8961e };

function roundedRect(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ShapeGeometry(s, 6);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) - x) / w, (pos.getY(i) - y) / h);
  return g;
}

const FACE_GEO = roundedRect(CARD_W, CARD_H, 0.003);
const HILITE_GEO = roundedRect(CARD_W + 0.006, CARD_H + 0.006, 0.0045);
const BOX_MAT = new THREE.MeshLambertMaterial({ color: 0xe9e4d8 });

interface Node { group: THREE.Group; rev: number; kind: string; n: number; cardMeshes: THREE.Object3D[] }

export class TableView {
  readonly root = new THREE.Group();
  private nodes = new Map<string, Node>();
  private hilites: Record<HandName, THREE.Mesh>;

  constructor(private tex: Textures) {
    const top = new THREE.Mesh(new THREE.BoxGeometry(TABLE.w, 0.03, TABLE.d), new THREE.MeshLambertMaterial({ color: 0x6b4a2f }));
    top.position.y = -0.015;
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(MAT.w, MAT.d), new THREE.MeshLambertMaterial({ color: 0x24583f }));
    mat.rotation.x = -Math.PI / 2;
    mat.position.y = 0.0002;
    this.root.add(top, mat);
    const mk = (h: HandName) => {
      const m = new THREE.Mesh(HILITE_GEO, new THREE.MeshBasicMaterial({ color: HAND_COLOR[h], transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
      m.visible = false;
      return m;
    };
    this.hilites = { left: mk('left'), right: mk('right') };
  }

  sync(state: TableState, ix: Interaction) {
    for (const [id, node] of this.nodes) {
      if (!state.decklets[id]) { this.root.remove(node.group); this.nodes.delete(id); }
    }
    for (const d of Object.values(state.decklets)) {
      let node = this.nodes.get(d.id);
      const kind = `${d.layout.kind}${d.faceUp ? 'U' : 'D'}`;
      if (!node || node.rev !== d.rev || node.kind !== kind || node.n !== d.cards.length) {
        if (node) this.root.remove(node.group);
        node = this.build(state, d);
        this.nodes.set(d.id, node);
        this.root.add(node.group);
      }
      node.group.position.set(...d.pos);
      node.group.quaternion.set(...d.quat);
      if (d.tapped) node.group.quaternion.multiply(TAP_Q);
      if (d.layout.kind === 'grid') {
        const cells = deckletCells(d);
        node.cardMeshes.forEach((m, i) => m.position.set(cells[i].x, cells[i].y, i * GRID_DZ));
      }
    }
    for (const h of HANDS) this.placeHilite(state, ix.hands[h], this.hilites[h]);
  }

  private placeHilite(state: TableState, h: HandRt, mesh: THREE.Mesh) {
    const hv = h.hover;
    const node = hv && this.nodes.get(hv.d);
    const d = hv && state.decklets[hv.d];
    if (!hv || !node || !d) { mesh.visible = false; mesh.removeFromParent(); return; }
    if (mesh.parent !== node.group) node.group.add(mesh);
    mesh.visible = true;
    const e = deckletExtents(d);
    if (d.layout.kind === 'grid' && hv.cell >= 0) {
      const c = deckletCells(d)[hv.cell];
      mesh.position.set(c.x, c.y, hv.cell * GRID_DZ - 0.0001);
      mesh.rotation.set(0, 0, 0);
    } else if (hv.face === 'top') {
      mesh.position.set(0, 0, e.thick - 0.0001);
      mesh.rotation.set(0, 0, 0);
    } else {
      mesh.position.set(0, 0, 0.0001);
      mesh.rotation.set(0, Math.PI, 0);
    }
  }

  private build(state: TableState, d: Decklet): Node {
    const group = new THREE.Group();
    const cardMeshes: THREE.Object3D[] = [];
    const def = (id: string) => state.defs[state.cards[id]?.def];
    const front = (id: string) => this.tex.material(this.tex.face(def(id), state.cards[id]?.face ?? 0));
    const back = this.tex.material(this.tex.back);
    const quad = (m: THREE.Material, z: number, flip: boolean) => {
      const q = new THREE.Mesh(FACE_GEO, m);
      q.position.z = z;
      if (flip) q.rotation.y = Math.PI;
      return q;
    };
    const n = d.cards.length;
    if (d.layout.kind === 'grid') {
      d.cards.forEach(id => {
        const g = new THREE.Group();
        g.add(quad(d.faceUp ? front(id) : back, 0.00005, false), quad(d.faceUp ? back : front(id), -0.00005, true));
        group.add(g);
        cardMeshes.push(g);
      });
    } else {
      const thick = Math.max(n, 1) * CARD_T;
      if (n > 1) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(CARD_W * 0.985, CARD_H * 0.985, thick), BOX_MAT);
        box.position.z = thick / 2;
        group.add(box);
      }
      const topId = d.cards[0];
      const botId = d.cards[n - 1];
      group.add(quad(d.faceUp ? front(topId) : back, thick + 0.00005, false));
      group.add(quad(d.faceUp ? back : front(botId), -0.00005, true));
    }
    return { group, rev: d.rev, kind: `${d.layout.kind}${d.faceUp ? 'U' : 'D'}`, n, cardMeshes };
  }
}

/** Controller stand-ins, fingertip cursors, and the head-facing hover preview. */
export class HandsView {
  readonly group = new THREE.Group();
  private parts: Record<HandName, { body: THREE.Mesh; cursor: THREE.Mesh; tip: THREE.Mesh }>;
  private preview: Record<HandName, THREE.Group>;

  constructor(private tex: Textures) {
    const mk = (h: HandName) => {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.035, 0.11), new THREE.MeshLambertMaterial({ color: 0x333a44 }));
      const cursor = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.009, 24), new THREE.MeshBasicMaterial({ color: HAND_COLOR[h], side: THREE.DoubleSide, depthTest: false, transparent: true }));
      cursor.renderOrder = 10;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.003, 10, 8), new THREE.MeshBasicMaterial({ color: HAND_COLOR[h] }));
      this.group.add(body, cursor, tip);
      return { body, cursor, tip };
    };
    this.parts = { left: mk('left'), right: mk('right') };
    const pv = () => { const g = new THREE.Group(); g.visible = false; this.group.add(g); return g; };
    this.preview = { left: pv(), right: pv() };
  }

  update(state: TableState, ix: Interaction, now: number) {
    for (const name of HANDS) {
      const h = ix.hands[name];
      const p = this.parts[name];
      p.body.visible = p.cursor.visible = p.tip.visible = h.tracked;
      if (!h.tracked) continue;
      p.body.position.copy(h.gripP).add(new THREE.Vector3(0, 0, 0.02).applyQuaternion(h.gripQ));
      p.body.quaternion.copy(h.gripQ);
      p.tip.position.copy(h.tip);
      if (h.touching) {
        p.cursor.position.set(h.tip.x, h.surfaceY + 0.0008, h.tip.z);
        p.cursor.rotation.set(-Math.PI / 2, 0, 0);
      } else {
        p.cursor.position.copy(h.tip);
        p.cursor.quaternion.copy(h.gripQ);
      }
      const s = h.held ? 0.6 : h.hover ? 1.4 : 1;
      p.cursor.scale.setScalar(s);
    }
    const shown = ix.previews(now);
    for (const name of HANDS) {
      const g = this.preview[name];
      const item = shown.find(s => s.hand === name);
      if (!item) { g.visible = false; continue; }
      const inst = state.cards[item.card];
      const def = state.defs[inst?.def];
      if (!def) { g.visible = false; continue; }
      const key = `${item.card}|${inst.face}`;
      if (g.userData.key !== key) {
        g.clear();
        const faces = def.faces.length > 1 ? def.faces.map((_, i) => i) : [inst.face];
        const s = TUNE.previewHeight / CARD_H;
        faces.forEach((f, i) => {
          const m = new THREE.Mesh(FACE_GEO, new THREE.MeshBasicMaterial({ map: this.tex.face(def, f, true), depthTest: false, transparent: true }));
          m.renderOrder = 20;
          m.scale.setScalar(s);
          m.position.x = (i - (faces.length - 1) / 2) * CARD_W * s * 1.04;
          g.add(m);
        });
        g.userData.key = key;
      }
      const h = ix.hands[name];
      const dir = h.tip.clone().sub(ix.headP).normalize();
      const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(name === 'left' ? -0.09 : 0.09);
      g.position.copy(ix.headP).addScaledVector(dir, TUNE.previewDist).add(side).add(new THREE.Vector3(0, 0.06, 0));
      g.quaternion.copy(ix.headQ);
      g.visible = true;
    }
  }
}
