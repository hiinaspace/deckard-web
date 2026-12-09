import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { PieceDef, Quat4 } from './table';

// Board-game pieces from packs: a glTF/GLB mesh or a simple shape (disc, cube, pawn), authored
// +Y up in metres, shown in an item's +Z-up frame in one of the orientations it can rest in.
// Meshes load lazily; `pieceGen` bumps when one arrives so views rebuild their placeholders.

export let pieceGen = 0;
const models = new Map<string, THREE.Object3D | 'loading' | 'failed'>();
const loader = new GLTFLoader();

/** Load a piece's mesh (once); resolves with it, or null when it has none or it fails. */
export function loadModel(url: string): Promise<THREE.Object3D | null> {
  return new Promise(resolve => {
    loader.load(url, g => { models.set(url, g.scene); pieceGen++; resolve(g.scene); }, undefined, e => {
      console.warn('piece mesh', url, e); models.set(url, 'failed'); resolve(null);
    });
  });
}

const mats = new Map<string, THREE.Material>();
const mat = (color = '#c9b48a') => {
  let m = mats.get(color);
  if (!m) mats.set(color, m = new THREE.MeshStandardMaterial({ color, roughness: 0.45 }));
  return m;
};
const geos = new Map<string, THREE.BufferGeometry>();

/** The +Y-up model for a shape piece. */
function shapeModel(def: PieceDef): THREE.Object3D {
  const [w, h, dpt] = def.dims ?? [0.02, 0.02, 0.02];
  const key = `${def.shape}|${w}|${h}|${dpt}`;
  let g = geos.get(key);
  if (!g) {
    switch (def.shape) {
      case 'disc': g = new THREE.CylinderGeometry(w / 2, w / 2, h, 40); break;
      case 'pawn': {
        // A lathe profile: base, waist, neck, head; width w, height h.
        const r = w / 2;
        const pts = [[0, 0], [r, 0], [r, h * 0.08], [r * 0.62, h * 0.16], [r * 0.36, h * 0.5], [r * 0.55, h * 0.58], [r * 0.3, h * 0.64]]
          .map(([x, y]) => new THREE.Vector2(x, y));
        for (let i = 0; i <= 10; i++) { const a = -Math.PI / 2 + (i / 10) * Math.PI; pts.push(new THREE.Vector2(Math.cos(a) * r * 0.5, h * 0.82 + Math.sin(a) * h * 0.18)); }
        g = new THREE.LatheGeometry(pts, 32);
        g.translate(0, -h / 2, 0);
        break;
      }
      default: g = new THREE.BoxGeometry(w, h, dpt);
    }
    geos.set(key, g);
  }
  return new THREE.Mesh(g, mat(def.color));
}

/** The model to show, or a stand-in while the mesh loads (or if it failed). */
function model(def: PieceDef): THREE.Object3D {
  if (!def.mesh) return shapeModel(def);
  const m = models.get(def.mesh);
  if (m && m !== 'loading' && m !== 'failed') return m.clone();
  if (!m) { models.set(def.mesh, 'loading'); void loadModel(def.mesh); }
  return shapeModel({ ...def, shape: 'cube', color: m === 'failed' ? '#a33' : '#888' });
}

/**
 * One piece in rest `rest`, turned `yaw` about the item's +Z: centred on the item's (0, 0) and
 * standing on z = 0.
 */
export function pieceObject(def: PieceDef, rest: number, yaw: number): THREE.Object3D {
  const inner = model(def);
  if (def.mesh && def.scale) inner.scale.setScalar(def.scale);
  const q = new THREE.Quaternion(...(def.rests[rest] ?? def.rests[0]));
  const posed = new THREE.Group();
  posed.add(inner);
  posed.quaternion.copy(q);
  posed.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(posed);
  const c = box.getCenter(new THREE.Vector3());
  posed.position.set(-c.x, -c.y, -box.min.z);
  const out = new THREE.Group();
  out.add(posed);
  out.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), yaw);
  return out;
}

// ---- for pack loading ----------------------------------------------------------------

const AXES: Record<string, THREE.Vector3> = {
  '+x': new THREE.Vector3(1, 0, 0), '-x': new THREE.Vector3(-1, 0, 0),
  '+y': new THREE.Vector3(0, 1, 0), '-y': new THREE.Vector3(0, -1, 0),
  '+z': new THREE.Vector3(0, 0, 1), '-z': new THREE.Vector3(0, 0, -1),
};
const UP = new THREE.Vector3(0, 0, 1);

/**
 * Rest orientations from the model axes that point up in each ("+y": stands as authored; "-y":
 * upside down), each keeping the model's -Z toward the viewer where it can.
 */
export function restsFromAxes(axes: string[]): Quat4[] {
  return axes.map(a => {
    const v = AXES[a.toLowerCase()];
    if (!v) throw new Error(`rest "${a}": expected one of ${Object.keys(AXES).join(' ')}`);
    // Model +Y up → item +Z up is a quarter turn about X; then turn the named axis to +Y first.
    const toUp = new THREE.Quaternion().setFromUnitVectors(v, new THREE.Vector3(0, 1, 0));
    if (v.y < -0.5) toUp.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2).multiply(toUp);
    return [q.x, q.y, q.z, q.w];
  });
}

/** For each rest, the rest whose up direction is most nearly its down (where turning over lands). */
export function flipsFor(rests: Quat4[]): number[] {
  const ups = rests.map(r => UP.clone().applyQuaternion(new THREE.Quaternion(...r).invert()));
  return ups.map(u => {
    let best = 0, bd = Infinity;
    ups.forEach((o, j) => { const d = o.distanceTo(u.clone().negate()); if (d < bd) { bd = d; best = j; } });
    return best;
  });
}

/** Footprint and height over all rests (m), measured from the model. */
export async function measure(def: Omit<PieceDef, 'foot' | 'h'>): Promise<{ foot: number; h: number }> {
  if (def.mesh) await loadModel(def.mesh);
  let foot = 0.005, h = 0.002;
  def.rests.forEach((_, i) => {
    const o = pieceObject({ ...def, foot: 0, h: 0 } as PieceDef, i, 0);
    o.updateMatrixWorld(true);
    const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
    foot = Math.max(foot, s.x, s.y);
    h = Math.max(h, s.z);
  });
  return { foot, h };
}
