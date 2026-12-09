// Dice throws with real physics (Rapier). The thrower simulates once, from the hand's release
// velocity plus a random spin, on the table top with invisible walls at its edges; the roll op
// then carries the outcome (each die's face, turn and resting spot) and a compact 30 Hz path
// that every peer replays. So no peer needs a deterministic engine, and the op applier stays pure.

import * as THREE from 'three';
import { CENTER, TABLE } from './dims';
import { DIE } from './items';
import { dieQuat } from './itemview';
import type { Quat4, Vec3 } from './table';

type Rapier = typeof import('@dimforge/rapier3d-compat');
let R: Rapier | null = null;
let loading: Promise<void> | null = null;

/** Start loading the physics engine (a WASM module, ~2 MB) in the background. */
export function preloadPhysics() {
  loading ??= import('@dimforge/rapier3d-compat')
    .then(async m => { await m.init(); R = m; })
    .catch(e => { console.warn('physics failed to load', e); });
  return loading;
}
export const physicsReady = () => R !== null;

export const PATH_HZ = 30;
const STEP_HZ = 120;
const MAX_S = 4;
/** Hand speeds over this are slowed to it, so a wild flick stays on the table. */
const MAX_THROW = 2.2;

export interface DieStart { p: THREE.Vector3; q: THREE.Quaternion }
export interface RolledDie { v: number; yaw: number; at: [number, number] }
export interface Roll {
  /** The dice decklet's new pose (the dice's centre on the table, square to the table). */
  pos: Vec3; quat: Quat4;
  dice: RolledDie[];
  /** Per frame, per die: x, y, z in mm and the quaternion ×10000, as integers. */
  path: number[];
}

const TABLED = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const TABLED_INV = TABLED.clone().invert();
const Z = new THREE.Vector3(0, 0, 1);

/** Which face is up, and the turn about it, for a die resting with world rotation `q`. */
function faceOf(q: THREE.Quaternion): { v: number; yaw: number; dot: number } {
  const local = TABLED_INV.clone().multiply(q); // in a tabled decklet's frame (+Z up)
  let best = { v: 1, yaw: 0, dot: -2 };
  for (let v = 1; v <= 6; v++) {
    const rel = local.clone().multiply(dieQuat(v, 0).invert());
    const dot = Z.clone().applyQuaternion(rel).z;
    if (dot > best.dot) {
      // rel is (nearly) a turn about Z: read its angle.
      const x = new THREE.Vector3(1, 0, 0).applyQuaternion(rel);
      best = { v, yaw: Math.atan2(x.y, x.x), dot };
    }
  }
  return best;
}

/** Simulate a throw; null if the engine isn't loaded yet. Table space: the top is y = 0. */
export function simulateRoll(start: DieStart[], vel: THREE.Vector3, rnd: () => number = Math.random): Roll | null {
  if (!R) return null;
  const world = new R.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / STEP_HZ;
  try {
    const hx = TABLE.w / 2, hz = TABLE.d / 2;
    const fixed = (x: number, y: number, z: number, ex: number, ey: number, ez: number) => {
      const b = world.createRigidBody(R!.RigidBodyDesc.fixed().setTranslation(x, y, z));
      world.createCollider(R!.ColliderDesc.cuboid(ex, ey, ez).setFriction(0.6).setRestitution(0.35), b);
    };
    fixed(CENTER.x, -0.05, CENTER.z, hx, 0.05, hz); // the table top
    fixed(CENTER.x - hx - 0.01, 0.15, CENTER.z, 0.01, 0.15, hz); // walls just past its edges
    fixed(CENTER.x + hx + 0.01, 0.15, CENTER.z, 0.01, 0.15, hz);
    fixed(CENTER.x, 0.15, CENTER.z - hz - 0.01, hx, 0.15, 0.01);
    fixed(CENTER.x, 0.15, CENTER.z + hz + 0.01, hx, 0.15, 0.01);

    const v = vel.clone();
    if (v.length() > MAX_THROW) v.setLength(MAX_THROW);
    const h = DIE / 2, round = DIE * 0.16;
    const bodies = start.map(s => {
      const jitter = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(0.25);
      const spin = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize().multiplyScalar(15 + rnd() * 20);
      const b = world.createRigidBody(R!.RigidBodyDesc.dynamic()
        .setTranslation(s.p.x, Math.max(s.p.y, h + 0.002), s.p.z)
        .setRotation({ x: s.q.x, y: s.q.y, z: s.q.z, w: s.q.w })
        .setLinvel(v.x + jitter.x, v.y + jitter.y, v.z + jitter.z)
        .setAngvel({ x: spin.x, y: spin.y, z: spin.z })
        .setCcdEnabled(true)
        .setLinearDamping(0.05).setAngularDamping(0.3));
      world.createCollider(R!.ColliderDesc.roundCuboid(h - round, h - round, h - round, round)
        .setDensity(1200).setFriction(0.5).setRestitution(0.4), b);
      return b;
    });

    const path: number[] = [];
    const record = () => {
      for (const b of bodies) {
        const t = b.translation(), r = b.rotation();
        path.push(Math.round(t.x * 1000), Math.round(t.y * 1000), Math.round(t.z * 1000),
          Math.round(r.x * 10000), Math.round(r.y * 10000), Math.round(r.z * 10000), Math.round(r.w * 10000));
      }
    };
    record();
    let still = 0, nudges = 0;
    for (let i = 1; i <= MAX_S * STEP_HZ; i++) {
      world.step();
      if (i % (STEP_HZ / PATH_HZ) === 0) record();
      const moving = bodies.some(b => { const l = b.linvel(), a = b.angvel(); return Math.hypot(l.x, l.y, l.z) > 0.01 || Math.hypot(a.x, a.y, a.z) > 0.2; });
      still = moving ? 0 : still + 1;
      if (still > STEP_HZ * 0.25) {
        // A die resting cocked (on another die or against a wall) gets a little knock, as you
        // would give a real one, so every die ends flat and its face is unambiguous.
        const cocked = bodies.filter(b => { const r = b.rotation(); return faceOf(new THREE.Quaternion(r.x, r.y, r.z, r.w)).dot < 0.9995; });
        if (!cocked.length || nudges >= 4) break;
        nudges++;
        still = 0;
        for (const b of cocked) {
          b.wakeUp();
          b.setLinvel({ x: (rnd() - 0.5) * 0.3, y: 0.35, z: (rnd() - 0.5) * 0.3 }, true);
          b.setAngvel({ x: (rnd() - 0.5) * 12, y: (rnd() - 0.5) * 12, z: (rnd() - 0.5) * 12 }, true);
        }
      }
    }

    // Rest: faces from the final rotations; the group's centre becomes the decklet's pose.
    const ends = bodies.map(b => {
      const t = b.translation(), r = b.rotation();
      return { p: new THREE.Vector3(t.x, t.y, t.z), q: new THREE.Quaternion(r.x, r.y, r.z, r.w) };
    });
    const c = ends.reduce((a, e) => a.add(e.p), new THREE.Vector3()).multiplyScalar(1 / ends.length);
    const dice = ends.map(e => {
      const { v, yaw } = faceOf(e.q);
      const off = e.p.clone().sub(c).applyQuaternion(TABLED_INV);
      return { v, yaw, at: [Math.round(off.x * 10000) / 10000, Math.round(off.y * 10000) / 10000] as [number, number] };
    });
    return { pos: [c.x, 0.0002, c.z], quat: TABLED.toArray() as Quat4, dice, path };
  } finally {
    world.free();
  }
}

/** Frame `f` (fractional) of die `i` from a recorded path, in table space. */
export function pathPose(path: number[], n: number, f: number, i: number, outP: THREE.Vector3, outQ: THREE.Quaternion) {
  const frames = path.length / (7 * n);
  const f0 = Math.max(0, Math.min(frames - 1, Math.floor(f)));
  const f1 = Math.min(frames - 1, f0 + 1);
  const a = Math.max(0, Math.min(1, f - f0));
  const at = (fr: number) => (fr * n + i) * 7;
  const o0 = at(f0), o1 = at(f1);
  outP.set(path[o0] / 1000, path[o0 + 1] / 1000, path[o0 + 2] / 1000)
    .lerp(new THREE.Vector3(path[o1] / 1000, path[o1 + 1] / 1000, path[o1 + 2] / 1000), a);
  outQ.set(path[o0 + 3], path[o0 + 4], path[o0 + 5], path[o0 + 6]).normalize()
    .slerp(new THREE.Quaternion(path[o1 + 3], path[o1 + 4], path[o1 + 5], path[o1 + 6]).normalize(), a);
}

export const pathFrames = (path: number[], n: number) => path.length / (7 * n);

/**
 * Test check: throw `n` dice a few times and measure how far the last recorded frame is from the
 * resting pose the op would give (decklet pose + `at` + face/turn). Large = a visible snap.
 */
export function restMismatch(n = 8, throws = 12) {
  let maxM = 0, maxDeg = 0;
  for (let k = 0; k < throws; k++) {
    const starts = Array.from({ length: n }, (_, i) => ({ p: new THREE.Vector3(0.05 * i - 0.1, 0.25, 0.2), q: new THREE.Quaternion().random() }));
    const r = simulateRoll(starts, new THREE.Vector3(0.2 * k - 0.5, 0.5, -1.2));
    if (!r) return null;
    const dq = new THREE.Quaternion(...r.quat);
    const frames = pathFrames(r.path, n);
    r.dice.forEach((d, i) => {
      const p = new THREE.Vector3(), q = new THREE.Quaternion();
      pathPose(r.path, n, frames - 1, i, p, q);
      const restP = new THREE.Vector3(d.at[0], d.at[1], DIE / 2).applyQuaternion(dq).add(new THREE.Vector3(...r.pos));
      const restQ = dq.clone().multiply(dieQuat(d.v, d.yaw));
      maxM = Math.max(maxM, Math.hypot(p.x - restP.x, p.z - restP.z));
      maxDeg = Math.max(maxDeg, THREE.MathUtils.radToDeg(q.angleTo(restQ)));
    });
  }
  return { maxM, maxDeg };
}
