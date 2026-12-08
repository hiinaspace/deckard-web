import * as THREE from 'three';
import type { Textures } from './cards';
import { velvetMaterial, woodMaterial } from './surfaces';
import { CARD_H, CARD_SCALE, CARD_T, CARD_W, GRID_DZ, MAT, TABLE } from './dims';
import { HANDS, type HandName } from './input';
import { deckletCells, deckletExtents, deckletMatrix, TAP_Q, type HandRt, type Interaction } from './interaction';
import { TUNE } from './tune';
import type { Decklet, TableState } from './table';

// Rendering is concrete: a stack is a box plus two face quads, a grid is one two-sided quad per
// card laid out on the CPU. Nodes rebuild when a decklet's rev (or the card scale) changes.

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

/** Card-sized geometry for the current card scale. */
const geo = (() => {
  let scale = -1;
  let face: THREE.BufferGeometry, hilite: THREE.BufferGeometry, unit: THREE.BufferGeometry;
  return () => {
    if (scale !== CARD_SCALE) {
      face?.dispose(); hilite?.dispose();
      scale = CARD_SCALE;
      face = roundedRect(CARD_W, CARD_H, 0.003 * scale);
      hilite = roundedRect(CARD_W + 0.006, CARD_H + 0.006, 0.0045 * scale);
    }
    unit ??= roundedRect(0.063, 0.088, 0.003); // previews scale this themselves
    return { face, hilite, unit };
  };
})();

// Card stock: lit and slightly glossy, like a sleeved card under a lamp (the Udon build used
// Filamented PBR with image-based light). The scene environment supplies the reflections.
const EDGE_MAT = new THREE.MeshStandardMaterial({ color: 0xe9e4d8, roughness: 0.85 });

interface Node { group: THREE.Group; rev: number; kind: string; n: number; scale: number; cardMeshes: THREE.Object3D[] }

export class TableView {
  readonly root = new THREE.Group();
  private nodes = new Map<string, Node>();
  private hilites: Record<HandName, THREE.Mesh>;

  constructor(private tex: Textures) {
    const aniso = tex.maxAnisotropy;
    const top = new THREE.Mesh(new THREE.BoxGeometry(TABLE.w, 0.03, TABLE.d), woodMaterial(TABLE.w, TABLE.d, aniso));
    top.position.y = -0.015;
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(MAT.w, MAT.d), velvetMaterial(MAT.w, MAT.d, aniso));
    mat.rotation.x = -Math.PI / 2;
    mat.position.y = 0.0002;
    this.root.add(top, mat);
    const mk = (h: HandName) => {
      const m = new THREE.Mesh(geo().hilite, new THREE.MeshBasicMaterial({ color: HAND_COLOR[h], transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
      m.visible = false;
      return m;
    };
    this.hilites = { left: mk('left'), right: mk('right') };
  }

  /** Shown pose per decklet, eased toward the state pose when no hand holds it (kept across rebuilds). */
  private shown = new Map<string, { p: THREE.Vector3; q: THREE.Quaternion }>();

  /** Where a decklet is drawn right now (table space), for tests. */
  shownPos(id: string) { return this.shown.get(id)?.p.toArray() ?? null; }

  sync(state: TableState, ix: Interaction, dt = 0) {
    for (const [id, node] of this.nodes) {
      if (!state.decklets[id]) { this.root.remove(node.group); this.nodes.delete(id); this.shown.delete(id); }
    }
    const ease = 1 - Math.exp(-dt * TUNE.settleRate);
    for (const d of Object.values(state.decklets)) {
      let node = this.nodes.get(d.id);
      const kind = `${d.layout.kind}${d.faceUp ? 'U' : 'D'}`;
      if (!node || node.rev !== d.rev || node.kind !== kind || node.n !== d.cards.length || node.scale !== CARD_SCALE) {
        if (node) this.root.remove(node.group);
        node = this.build(state, d);
        this.nodes.set(d.id, node);
        this.root.add(node.group);
      }
      const tp = new THREE.Vector3(...d.pos);
      const tq = new THREE.Quaternion(...d.quat);
      if (d.tapped) tq.multiply(TAP_Q);
      let sh = this.shown.get(d.id);
      if (!sh || ix.heldBy(d.id) || dt <= 0) {
        sh = { p: tp, q: tq };
        this.shown.set(d.id, sh);
      } else {
        // Set-down cards settle onto the table and taps turn, rather than jumping.
        sh.p.lerp(tp, ease);
        sh.q.slerp(tq, ease);
        if (sh.p.distanceToSquared(tp) < 1e-8 && sh.q.angleTo(tq) < 1e-3) { sh.p.copy(tp); sh.q.copy(tq); }
      }
      node.group.position.copy(sh.p);
      node.group.quaternion.copy(sh.q);
      if (d.layout.kind === 'grid') {
        const cells = deckletCells(d);
        node.cardMeshes.forEach((m, i) => m.position.set(cells[i].x, cells[i].y, i * GRID_DZ));
      }
    }
    for (const h of HANDS) {
      this.hilites[h].geometry = geo().hilite;
      this.placeHilite(state, ix.hands[h], this.hilites[h]);
    }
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
    const back = (id: string) => this.tex.material(this.tex.backFor(def(id)));
    const quad = (m: THREE.Material, z: number, flip: boolean) => {
      const q = new THREE.Mesh(geo().face, m);
      q.position.z = z;
      if (flip) q.rotation.y = Math.PI;
      return q;
    };
    const n = d.cards.length;
    if (d.layout.kind === 'grid') {
      d.cards.forEach(id => {
        const g = new THREE.Group();
        g.add(quad(d.faceUp ? front(id) : back(id), 0.00005, false), quad(d.faceUp ? back(id) : front(id), -0.00005, true));
        group.add(g);
        cardMeshes.push(g);
      });
    } else {
      const thick = Math.max(n, 1) * CARD_T;
      if (n > 1) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(CARD_W * 0.985, CARD_H * 0.985, thick), EDGE_MAT);
        box.position.z = thick / 2;
        group.add(box);
      }
      const topId = d.cards[0];
      const botId = d.cards[n - 1];
      group.add(quad(d.faceUp ? front(topId) : back(topId), thick + 0.00005, false));
      group.add(quad(d.faceUp ? back(botId) : front(botId), -0.00005, true));
    }
    return { group, rev: d.rev, kind: `${d.layout.kind}${d.faceUp ? 'U' : 'D'}`, n, scale: CARD_SCALE, cardMeshes };
  }
}

function countTexture(n: number) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000a'; g.beginPath(); g.roundRect(4, 4, 248, 120, 28); g.fill();
  g.fillStyle = '#fff'; g.font = 'bold 84px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(`×${n}`, 128, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface PreviewNode { group: THREE.Group; faces: THREE.Group; count: THREE.Mesh; tether: THREE.Line; key: string; shown: boolean }

/** Controller stand-ins, fingertip cursors, and the hover preview. */
export class HandsView {
  readonly group = new THREE.Group();
  private parts: Record<HandName, { body: THREE.Mesh; cursor: THREE.Mesh; tip: THREE.Mesh }>;
  private preview: Record<HandName, PreviewNode>;
  private lastNow = 0;

  constructor(private tex: Textures) {
    const mk = (h: HandName) => {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.035, 0.11), new THREE.MeshStandardMaterial({ color: 0x333a44, roughness: 0.6 }));
      const cursor = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.009, 24), new THREE.MeshBasicMaterial({ color: HAND_COLOR[h], side: THREE.DoubleSide, depthTest: false, transparent: true }));
      cursor.renderOrder = 10;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.003, 10, 8), new THREE.MeshBasicMaterial({ color: HAND_COLOR[h] }));
      this.group.add(body, cursor, tip);
      return { body, cursor, tip };
    };
    this.parts = { left: mk('left'), right: mk('right') };
    const pv = (h: HandName): PreviewNode => {
      const group = new THREE.Group();
      group.visible = false;
      const faces = new THREE.Group();
      const count = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.5), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false }));
      count.renderOrder = 21;
      group.add(faces, count);
      const tether = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
        new THREE.LineBasicMaterial({ color: HAND_COLOR[h], transparent: true, opacity: 0.6, depthTest: false }));
      tether.renderOrder = 19;
      tether.frustumCulled = false;
      tether.visible = false;
      this.group.add(group, tether);
      return { group, faces, count, tether, key: '', shown: false };
    };
    this.preview = { left: pv('left'), right: pv('right') };
  }

  update(state: TableState, ix: Interaction, now: number, xr = true) {
    const dt = Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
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

    // Preview, as in the Udon build: straight ahead of the head at eye level (head forward
    // flattened to the horizontal), upright and turned to face you, eased into place, with a
    // tether back to the card it shows. Two hands previewing sit side by side, left on the left.
    const shown = ix.previews(now);
    const hU = TUNE.previewHeight;
    const wU = hU * (0.063 / 0.088);
    // Off-headset the camera looks down at the table, so there the preview follows the full view
    // direction instead of the horizon.
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(ix.headQ);
    if (xr) fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const ease = 1 - Math.pow(1 - 0.2, dt * 72);
    for (const name of HANDS) {
      const pn = this.preview[name];
      const item = shown.find(s => s.hand === name);
      const inst = item && state.cards[item.card];
      const def = inst && state.defs[inst.def];
      const src = item && state.decklets[item.d];
      if (!item || !inst || !def || !src) { pn.group.visible = pn.tether.visible = pn.shown = false; continue; }
      const faces = def.faces.length > 1 ? def.faces.map((_, i) => i) : [inst.face];
      const n = src.layout.kind === 'grid' ? 1 : src.cards.length;
      const key = `${item.card}|${inst.face}|${n}|${hU}`;
      if (pn.key !== key) {
        for (const c of pn.faces.children) ((c as THREE.Mesh).material as THREE.Material).dispose();
        pn.faces.clear();
        // Split cards read sideways: turn the preview a quarter clockwise.
        const sideways = def.layout === 'split';
        const cellW = sideways ? hU : wU;
        faces.forEach((f, i) => {
          const m = new THREE.Mesh(geo().unit, this.tex.flat(this.tex.face(def, f, true)));
          m.renderOrder = 20;
          m.scale.setScalar(hU / 0.088);
          if (sideways) m.rotation.z = -Math.PI / 2;
          m.position.x = (i - (faces.length - 1) / 2) * cellW * 1.04;
          pn.faces.add(m);
        });
        const totalW = faces.length * cellW * 1.04;
        (pn.count.material as THREE.MeshBasicMaterial).map?.dispose();
        (pn.count.material as THREE.MeshBasicMaterial).map = n > 1 ? countTexture(n) : null;
        (pn.count.material as THREE.MeshBasicMaterial).needsUpdate = true;
        pn.count.visible = n > 1;
        pn.count.scale.setScalar(hU * 0.28);
        pn.count.position.set(-totalW / 2 - hU * 0.16, -hU / 2 + hU * 0.07, 0);
        pn.key = key;
      }
      const pair = shown.length > 1 ? (name === 'left' ? -1 : 1) * (faces.length * wU * 1.04 / 2 + 0.02) : 0;
      const target = ix.headP.clone().addScaledVector(fwd, TUNE.previewDist).addScaledVector(right, pair);
      if (xr) target.y += TUNE.previewDY;
      if (!pn.shown) pn.group.position.copy(target); else pn.group.position.lerp(target, ease);
      if (xr) {
        const toHead = ix.headP.clone().sub(pn.group.position); toHead.y = 0;
        pn.group.rotation.set(0, Math.atan2(toHead.x, toHead.z), 0);
      } else pn.group.quaternion.copy(ix.headQ);
      pn.group.visible = pn.shown = true;

      // Tether: from the hovered card's center to the bottom middle of the preview.
      const m = deckletMatrix(src);
      const c = item.cell >= 0 ? deckletCells(src)[item.cell] : { x: 0, y: 0 };
      const from = new THREE.Vector3(c.x, c.y, item.face === 'top' ? deckletExtents(src).thick : 0).applyMatrix4(m);
      const to = new THREE.Vector3(0, -hU / 2, 0).applyMatrix4(pn.group.matrix.compose(pn.group.position, pn.group.quaternion, pn.group.scale));
      const pos = pn.tether.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, from.x, from.y, from.z); pos.setXYZ(1, to.x, to.y, to.z); pos.needsUpdate = true;
      pn.tether.visible = true;
    }
  }
}
