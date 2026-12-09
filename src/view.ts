import * as THREE from 'three';
import type { Textures } from './cards';
import { velvetMaterial, woodMaterial } from './surfaces';
import type { LayerItem } from './xrlayer';
import { buildItem, dieQuat, type ItemNode } from './itemview';
import { pieceGen } from './pieces';
import { DIE, diePos } from './items';
import { PATH_HZ, pathFrames, pathPose } from './dicesim';
import { CARD_H, CARD_SCALE, CARD_T, CARD_W, CENTER, GRID_DZ, MAT, TABLE, cardWH } from './dims';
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

/** Card-sized geometry for the current card scale, per card size (packs may differ from 63×88). */
const geo = (() => {
  let scale = -1;
  const sized = new Map<string, { face: THREE.BufferGeometry; hilite: THREE.BufferGeometry }>();
  let unit: THREE.BufferGeometry;
  return (d?: { size?: [number, number] }) => {
    if (scale !== CARD_SCALE) {
      for (const g of sized.values()) { g.face.dispose(); g.hilite.dispose(); }
      sized.clear();
      scale = CARD_SCALE;
    }
    const [w, h] = d ? cardWH(d) : [CARD_W, CARD_H];
    const key = `${w},${h}`;
    let g = sized.get(key);
    if (!g) sized.set(key, g = { face: roundedRect(w, h, 0.003 * scale), hilite: roundedRect(w + 0.006, h + 0.006, 0.0045 * scale) });
    unit ??= roundedRect(0.063, 0.088, 0.003); // previews scale this themselves
    return { ...g, unit };
  };
})();

// Card stock: lit and slightly glossy, like a sleeved card under a lamp (the Udon build used
// Filamented PBR with image-based light). The scene environment supplies the reflections.
const EDGE_MAT = new THREE.MeshStandardMaterial({ color: 0xe9e4d8, roughness: 0.85 });

interface Node { gen?: number; group: THREE.Group; rev: number; kind: string; n: number; scale: number; cardMeshes: THREE.Object3D[]; item?: ItemNode }

/** A thrown dice decklet in flight: from its release pose, spinning each die down to its face. */
interface Flight { from: { p: THREE.Vector3; q: THREE.Quaternion }; t0: number; axes: THREE.Vector3[]; spins: number[]; scatter: THREE.Vector2[]; phase: number[]; /** Recorded physics flight (dicesim), replayed instead of the scripted arc. */ path?: number[] }
/** Dice throw: the arc, then bounces and tumbling as they roll the rest of the way and regroup. */
const FLIGHT_S = 0.45, SETTLE_S = 1.1, LAND_AT = 0.7, BOUNCES = 3, BOUNCE_M = 0.04;

export class TableView {
  readonly root = new THREE.Group();
  private nodes = new Map<string, Node>();

  /** The die or piece meshes of a dice decklet, as last built. */
  itemMeshes(id: string): THREE.Object3D[] {
    const n = this.nodes.get(id);
    n?.group.updateWorldMatrix(true, true);
    return n?.item?.dice ?? [];
  }
  private hilites: Record<HandName, THREE.Mesh>;

  constructor(private tex: Textures) {
    const aniso = tex.maxAnisotropy;
    const top = new THREE.Mesh(new THREE.BoxGeometry(TABLE.w, 0.03, TABLE.d), woodMaterial(TABLE.w, TABLE.d, aniso));
    top.position.set(CENTER.x, -0.015, CENTER.z);
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(MAT.w, MAT.d), velvetMaterial(MAT.w, MAT.d, aniso));
    mat.rotation.x = -Math.PI / 2;
    mat.position.set(CENTER.x, 0.0002, CENTER.z);
    this.root.add(top, mat);
    for (const l of [this.strokeLine, this.counterLine]) { l.frustumCulled = false; l.visible = false; l.renderOrder = 15; this.root.add(l); }
    const mk = (h: HandName) => {
      const m = new THREE.Mesh(geo().hilite, new THREE.MeshBasicMaterial({ color: HAND_COLOR[h], transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
      m.visible = false;
      return m;
    };
    this.hilites = { left: mk('left'), right: mk('right') };
  }

  private clock = 0;
  private flights = new Map<string, Flight>();
  /** The stroke being drawn, before it is committed (the note redraws on commit). */
  private strokeLine = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 2048), 3)),
    new THREE.LineBasicMaterial({ color: 0x1c2747 }));
  /** Counter adjust: from the counter to the adjusting fingertip. */
  private counterLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: 0xe8c46a, transparent: true, opacity: 0.8, depthTest: false }));

  /** A dice decklet was just thrown from `from`: animate its flight to where the state put it. */
  throwFrom(id: string, from: { p: THREE.Vector3; q: THREE.Quaternion }, path?: number[]) {
    const n = 9;
    this.flights.set(id, {
      path,
      from: { p: from.p.clone(), q: from.q.clone() }, t0: this.clock,
      axes: Array.from({ length: n }, () => new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize()),
      spins: Array.from({ length: n }, () => 14 + Math.random() * 14),
      scatter: Array.from({ length: n }, () => new THREE.Vector2(Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.07)),
      phase: Array.from({ length: n }, () => Math.random() * 0.25),
    });
  }

  /** Shown pose per decklet, eased toward the state pose when no hand holds it (kept across rebuilds). */
  private shown = new Map<string, { p: THREE.Vector3; q: THREE.Quaternion }>();

  /** Where a decklet is drawn right now (table space), for tests. */
  shownPos(id: string) { return this.shown.get(id)?.p.toArray() ?? null; }
  /** Where a decklet is drawn right now, as a pose (a remote dice throw starts from here). */
  shownPose(id: string) { const sh = this.shown.get(id); return sh ? { p: sh.p.clone(), q: sh.q.clone() } : null; }

  sync(state: TableState, ix: Interaction, dt = 0) {
    this.clock += dt;
    for (const [id, node] of this.nodes) {
      if (!state.decklets[id]) { this.root.remove(node.group); node.item?.dispose(); this.nodes.delete(id); this.shown.delete(id); this.flights.delete(id); }
    }
    const ease = 1 - Math.exp(-dt * TUNE.settleRate);
    for (const d of Object.values(state.decklets)) {
      let node = this.nodes.get(d.id);
      const kind = `${d.layout.kind}${d.faceUp ? 'U' : 'D'}`;
      if (!node || node.rev !== d.rev || node.kind !== kind || node.n !== d.cards.length || node.scale !== CARD_SCALE || (d.piece && node.gen !== pieceGen)) {
        if (node) { this.root.remove(node.group); node.item?.dispose(); }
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
      const fl = this.flights.get(d.id);
      if (fl) this.fly(fl, node, d, sh, tp, tq);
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
    this.updateOverlays(state, ix);
  }

  private fly(fl: Flight, node: Node, d: Decklet, sh: { p: THREE.Vector3; q: THREE.Quaternion }, tp: THREE.Vector3, tq: THREE.Quaternion) {
    const t = this.clock - fl.t0;
    const n = d.dice?.length ?? 0;
    if (fl.path && n && fl.path.length % (7 * n) === 0) {
      // Replay the recorded flight: the decklet sits at its resting pose and each die is placed
      // from the path, brought into the decklet's frame.
      const f = t * PATH_HZ;
      if (f < pathFrames(fl.path, n) - 1) {
        sh.p.copy(tp); sh.q.copy(tq);
        const inv = new THREE.Matrix4().compose(tp, tq, new THREE.Vector3(1, 1, 1)).invert();
        const invQ = tq.clone().invert();
        const p = new THREE.Vector3(), q = new THREE.Quaternion();
        node.item?.dice.forEach((m, i) => {
          pathPose(fl.path!, n, f, i, p, q);
          m.position.copy(p.applyMatrix4(inv));
          m.quaternion.copy(invQ).multiply(q);
        });
        return;
      }
      fl.t0 = -Infinity; // done: fall through to the rest pose
    }
    if (t >= FLIGHT_S + SETTLE_S || fl.t0 === -Infinity) {
      this.flights.delete(d.id);
      sh.p.copy(tp); sh.q.copy(tq);
      node.item?.dice.forEach((m, i) => {
        const slot = diePos(d, i);
        m.position.set(slot.x, slot.y, DIE / 2);
        m.quaternion.copy(dieQuat(d.dice![i].v, d.dice![i].yaw));
      });
      return;
    }
    // A ballistic arc to a point short of the target, then decaying bounces while the group rolls
    // the rest of the way. Each die scatters a little, hops on its own phase and tumbles, then
    // regroups into its slot showing its rolled face.
    const dist = fl.from.p.distanceTo(tp);
    const apex = 0.04 + 0.25 * dist;
    const land = fl.from.p.clone().lerp(tp, LAND_AT);
    const total = FLIGHT_S + SETTLE_S;
    const u = t / total;
    let b = 0;
    if (t < FLIGHT_S) {
      const a = t / FLIGHT_S;
      sh.p.lerpVectors(fl.from.p, land, a);
      sh.p.y += 4 * apex * a * (1 - a);
    } else {
      b = (t - FLIGHT_S) / SETTLE_S;
      sh.p.lerpVectors(land, tp, 1 - Math.pow(1 - b, 2));
    }
    const e = 1 - Math.pow(1 - u, 3);
    sh.q.slerpQuaternions(fl.from.q, tq, e);
    const spread = t < FLIGHT_S ? t / FLIGHT_S : 1 - b * b * (3 - 2 * b);
    node.item?.dice.forEach((m, i) => {
      const k = i % fl.spins.length;
      const slot = diePos(d, i);
      // Bounce height decays with each bounce and reaches zero at the end.
      const bb = Math.min(1, b + (b > 0 ? fl.phase[k] * (1 - b) : 0));
      const hop = b > 0 ? BOUNCE_M * Math.pow(1 - bb, 2) * Math.abs(Math.sin(Math.PI * BOUNCES * bb)) : 0;
      m.position.set(slot.x + fl.scatter[k].x * spread, slot.y + fl.scatter[k].y * spread, DIE / 2 + hop);
      const left = fl.spins[k] * Math.pow(1 - u, 2);
      m.quaternion.copy(dieQuat(d.dice![i].v, d.dice![i].yaw)).premultiply(new THREE.Quaternion().setFromAxisAngle(fl.axes[k], left));
    });
  }

  private updateOverlays(state: TableState, ix: Interaction) {
    const st = ix.stroke;
    const nd = st && state.decklets[st.d];
    this.strokeLine.visible = !!nd;
    if (st && nd) {
      const m = deckletMatrix(nd);
      const { w, h } = nd.note!;
      const pos = this.strokeLine.geometry.attributes.position as THREE.BufferAttribute;
      const n = Math.min(st.pts.length / 2, 2048);
      const z = nd.faceUp ? 0.0008 : -0.0008;
      for (let i = 0; i < n; i++) {
        const u = st.pts[2 * i] / 10000, v = st.pts[2 * i + 1] / 10000;
        const lx = (u - 0.5) * w * (nd.faceUp ? 1 : -1), ly = (0.5 - v) * h;
        const p = new THREE.Vector3(lx, ly, z).applyMatrix4(m);
        pos.setXYZ(i, p.x, p.y, p.z);
      }
      pos.needsUpdate = true;
      this.strokeLine.geometry.setDrawRange(0, n);
    }
    const ca = ix.counterAdj;
    const cd = ca && state.decklets[ca.d];
    this.counterLine.visible = !!cd;
    if (ca && cd) {
      const pos = this.counterLine.geometry.attributes.position as THREE.BufferAttribute;
      const a = new THREE.Vector3(...cd.pos), b = ix.hands[ca.adj].tip;
      pos.setXYZ(0, a.x, a.y, a.z); pos.setXYZ(1, b.x, b.y, b.z); pos.needsUpdate = true;
    }
  }

  private placeHilite(state: TableState, h: HandRt, mesh: THREE.Mesh) {
    const hv = h.hover;
    const node = hv && this.nodes.get(hv.d);
    const d = hv && state.decklets[hv.d];
    if (!hv || !node || !d) { mesh.visible = false; mesh.removeFromParent(); return; }
    if (mesh.parent !== node.group) node.group.add(mesh);
    mesh.visible = true;
    mesh.geometry = d.kind ? geo().hilite : geo(d).hilite;
    const e = deckletExtents(d);
    if (d.kind) mesh.scale.set((2 * e.hx + 0.006) / (CARD_W + 0.006), (2 * e.hy + 0.006) / (CARD_H + 0.006), 1);
    else mesh.scale.set(1, 1, 1);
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
    if (d.kind) {
      const item = buildItem(d, d.piece && state.pieces?.[d.piece.key]);
      return { gen: pieceGen, group: item.group, rev: d.rev, kind: `${d.layout.kind}${d.faceUp ? 'U' : 'D'}`, n: d.cards.length, scale: CARD_SCALE, cardMeshes: [], item };
    }
    const group = new THREE.Group();
    const cardMeshes: THREE.Object3D[] = [];
    const def = (id: string) => state.defs[state.cards[id]?.def];
    const front = (id: string) => this.tex.material(this.tex.face(def(id), state.cards[id]?.face ?? 0));
    const back = (id: string) => this.tex.material(this.tex.backFor(def(id)));
    const quad = (m: THREE.Material, z: number, flip: boolean) => {
      const q = new THREE.Mesh(geo(d).face, m);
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
        const [cw, ch] = cardWH(d);
        const box = new THREE.Mesh(new THREE.BoxGeometry(cw * 0.985, ch * 0.985, thick), EDGE_MAT);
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

interface PreviewNode {
  group: THREE.Group; faces: THREE.Group; count: THREE.Mesh; tether: THREE.Line; key: string; shown: boolean;
  /** Transform button under a double-faced card's preview, pressed by the other hand's ray. */
  button: THREE.Mesh; target: { d: string; card: string } | null;
  /** What a quad layer needs to show the same faces (sideways split cards stay meshes). */
  layer: { texes: THREE.Texture[]; w: number; h: number } | null;
}

const BTN_W = 0.17, BTN_H = 0.036;
function buttonTexture(hot: boolean) {
  const c = document.createElement('canvas');
  c.width = 544; c.height = 116;
  const g = c.getContext('2d')!;
  g.fillStyle = hot ? '#4f6f99' : '#1b1f27e8'; g.beginPath(); g.roundRect(3, 3, 538, 110, 26); g.fill();
  g.strokeStyle = '#8fa3c0'; g.lineWidth = 4; g.stroke();
  g.fillStyle = '#eef0f3'; g.font = '600 44px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('⇄  shake to transform', 272, 60);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Controller stand-ins, fingertip cursors, and the hover preview. */
export class HandsView {
  readonly group = new THREE.Group();
  private parts: Record<HandName, { body: THREE.Mesh; cursor: THREE.Mesh; tip: THREE.Mesh; ray: THREE.Line }>;
  private btnTex = [buttonTexture(false), buttonTexture(true)];
  private preview: Record<HandName, PreviewNode>;
  private lastNow = 0;

  constructor(private tex: Textures) {
    const mk = (h: HandName) => {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.035, 0.11), new THREE.MeshStandardMaterial({ color: 0x333a44, roughness: 0.6 }));
      const cursor = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.009, 24), new THREE.MeshBasicMaterial({ color: HAND_COLOR[h], side: THREE.DoubleSide, depthTest: false, transparent: true }));
      cursor.renderOrder = 10;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.003, 10, 8), new THREE.MeshBasicMaterial({ color: HAND_COLOR[h] }));
      const ray = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
        new THREE.LineBasicMaterial({ color: HAND_COLOR[h], transparent: true, opacity: 0.8, depthTest: false }));
      ray.renderOrder = 22; ray.frustumCulled = false; ray.visible = false;
      this.group.add(body, cursor, tip, ray);
      return { body, cursor, tip, ray };
    };
    this.parts = { left: mk('left'), right: mk('right') };
    const pv = (h: HandName): PreviewNode => {
      const group = new THREE.Group();
      group.visible = false;
      const faces = new THREE.Group();
      const count = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.5), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false }));
      count.renderOrder = 21;
      const button = new THREE.Mesh(new THREE.PlaneGeometry(BTN_W, BTN_H), new THREE.MeshBasicMaterial({ map: this.btnTex[0], transparent: true, depthTest: false, toneMapped: false }));
      button.renderOrder = 22;
      button.visible = false;
      group.add(faces, count, button);
      const tether = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
        new THREE.LineBasicMaterial({ color: HAND_COLOR[h], transparent: true, opacity: 0.6, depthTest: false }));
      tether.renderOrder = 19;
      tether.frustumCulled = false;
      tether.visible = false;
      this.group.add(group, tether);
      return { group, faces, count, tether, key: '', shown: false, button, target: null, layer: null };
    };
    this.preview = { left: pv('left'), right: pv('right') };
  }

  /** The Transform button a ray hits (from any preview but `exclude`'s own), or null. */
  buttonHit(origin: THREE.Vector3, dir: THREE.Vector3, exclude: HandName) {
    for (const name of HANDS) {
      const pn = this.preview[name];
      if (name === exclude || !pn.shown || !pn.target || !pn.button.visible) continue;
      // Previews live in this group, which sits at the table root's origin: table space.
      pn.group.updateMatrix(); pn.button.updateMatrix();
      const m = new THREE.Matrix4().multiplyMatrices(pn.group.matrix, pn.button.matrix);
      const inv = m.clone().invert();
      const o = origin.clone().applyMatrix4(inv);
      const dd = origin.clone().add(dir).applyMatrix4(inv).sub(o);
      if (Math.abs(dd.z) < 1e-9) continue;
      const t = -o.z / dd.z;
      if (t <= 0) continue;
      const hit = o.clone().addScaledVector(dd, t);
      if (Math.abs(hit.x) <= BTN_W / 2 && Math.abs(hit.y) <= BTN_H / 2) return { hand: name, ...pn.target, point: hit.applyMatrix4(m) };
    }
    return null;
  }

  /** Test hook: table-space centre of the Transform button on `hand`'s preview, if shown. */
  buttonPos(hand: HandName) {
    const pn = this.preview[hand];
    if (!pn.shown || !pn.button.visible) return null;
    pn.group.updateMatrix(); pn.button.updateMatrix();
    return new THREE.Vector3().applyMatrix4(new THREE.Matrix4().multiplyMatrices(pn.group.matrix, pn.button.matrix));
  }

  /** Show a hand's pointer ray (table space) and light the button it's on. */
  setPointer(hand: HandName, from: THREE.Vector3 | null, to?: THREE.Vector3, over?: HandName) {
    const ray = this.parts[hand].ray;
    ray.visible = !!from;
    if (from && to) {
      const pos = ray.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, from.x, from.y, from.z); pos.setXYZ(1, to.x, to.y, to.z); pos.needsUpdate = true;
    }
    for (const name of HANDS) {
      const m = this.preview[name].button.material as THREE.MeshBasicMaterial;
      const hot = over === name || HANDS.some(h => h !== hand && this.parts[h].ray.visible && this.hot[h] === name);
      if (m.map !== this.btnTex[hot ? 1 : 0]) { m.map = this.btnTex[hot ? 1 : 0]; m.needsUpdate = true; }
    }
    this.hot[hand] = over ?? null;
  }
  private hot: Record<HandName, HandName | null> = { left: null, right: null };

  /** While true (XR with quad layers), preview faces are drawn by the compositor, not meshes. */
  layersActive = false;


  /** The shown previews, for QuadPreview: content, size and world pose. */
  layerItems(root: THREE.Matrix4): LayerItem[] {
    const out: LayerItem[] = [];
    for (const hand of HANDS) {
      const pn = this.preview[hand];
      pn.faces.visible = !(this.layersActive && pn.layer);
      if (!pn.shown || !pn.layer) continue;
      const { texes, w, h } = pn.layer;
      pn.group.updateMatrix();
      const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
      new THREE.Matrix4().multiplyMatrices(root, pn.group.matrix).decompose(pos, quat, new THREE.Vector3());
      out.push({
        hand, w, h, pos, quat,
        key: `${pn.key}|${texes.map(t => t.version).join(',')}`,
        draw: () => {
          const imgs = texes.map(t => t.image as HTMLCanvasElement);
          const cw = imgs[0].width, ch = imgs[0].height, gap = Math.round(cw * 0.04);
          const c = document.createElement('canvas');
          c.width = imgs.length * (cw + gap); c.height = ch;
          const g = c.getContext('2d')!;
          imgs.forEach((im, i) => g.drawImage(im, gap / 2 + i * (cw + gap), 0, cw, ch));
          return c;
        },
      });
    }
    return out;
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
      if (!item || !inst || !def || !src) { pn.group.visible = pn.tether.visible = pn.shown = false; pn.target = null; continue; }
      // Double-faced: the current face first (on the left), then the other.
      const faces = def.faces.length > 1 ? def.faces.map((_, i) => (inst.face + i) % def.faces.length) : [inst.face];
      // Card shape: the pack's (hanafuda are narrower), else 63×88.
      const aspect = def.size ? def.size[0] / def.size[1] : 0.063 / 0.088;
      const wU = hU * aspect;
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
          m.scale.set((hU / 0.088) * aspect / (0.063 / 0.088), hU / 0.088, 1);
          if (sideways) m.rotation.z = -Math.PI / 2;
          m.position.x = (i - (faces.length - 1) / 2) * cellW * 1.04;
          pn.faces.add(m);
        });
        const totalW = faces.length * cellW * 1.04;
        pn.layer = sideways ? null : { texes: faces.map(f => this.tex.face(def, f, true)), w: totalW, h: hU };
        (pn.count.material as THREE.MeshBasicMaterial).map?.dispose();
        (pn.count.material as THREE.MeshBasicMaterial).map = n > 1 ? countTexture(n) : null;
        (pn.count.material as THREE.MeshBasicMaterial).needsUpdate = true;
        pn.count.visible = n > 1;
        pn.count.scale.setScalar(hU * 0.28);
        pn.count.position.set(-totalW / 2 - hU * 0.16, -hU / 2 + hU * 0.07, 0);
        pn.button.visible = def.faces.length > 1;
        pn.button.position.set(0, hU / 2 + BTN_H / 2 + 0.012, 0);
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
      pn.target = def.faces.length > 1 ? { d: src.id, card: item.card } : null;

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
