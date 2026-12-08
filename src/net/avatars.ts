// Other players at the table: a head (a rounded block with a visor, facing where they look) and
// two fingertip cursors with a short pointing stub, tinted per seat. Poses come in table space
// and are smoothed toward the latest packet; an avatar fades out if its packets stop.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Pose } from './sync';

export const SEAT_COLORS = [0x8fd3ff, 0xffb070, 0x9be38f, 0xe39be0];

interface Body { group: THREE.Group; head: THREE.Object3D; hands: { left: THREE.Object3D; right: THREE.Object3D }; tips: { left: THREE.Mesh; right: THREE.Mesh }; last: number; pose: Pose }

const headGeo = new RoundedBoxGeometry(0.15, 0.17, 0.17, 3, 0.04);
const visorGeo = new THREE.BoxGeometry(0.13, 0.045, 0.01);
const tipGeo = new THREE.SphereGeometry(0.009, 16, 12);
const stubGeo = new THREE.CylinderGeometry(0.003, 0.005, 0.06, 8).rotateX(Math.PI / 2).translate(0, 0, 0.03);

export class Avatars {
  readonly group = new THREE.Group();
  private bodies = new Map<number, Body>();

  private body(seat: number): Body {
    let b = this.bodies.get(seat);
    if (b) return b;
    const color = SEAT_COLORS[seat % SEAT_COLORS.length];
    const skin = new THREE.MeshStandardMaterial({ color, roughness: 0.6, transparent: true, opacity: 0.85 });
    const visor = new THREE.MeshStandardMaterial({ color: 0x15181f, roughness: 0.25, metalness: 0.4 });
    const group = new THREE.Group();
    const head = new THREE.Group();
    const v = new THREE.Mesh(visorGeo, visor);
    v.position.set(0, 0.01, -0.086); // looking down -Z
    head.add(new THREE.Mesh(headGeo, skin), v);
    const hand = () => {
      const g = new THREE.Group();
      const tip = new THREE.Mesh(tipGeo, new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.2 }));
      const stub = new THREE.Mesh(stubGeo, skin);
      g.add(tip, stub);
      return { g, tip };
    };
    const l = hand(), r = hand();
    group.add(head, l.g, r.g);
    this.group.add(group);
    b = { group, head, hands: { left: l.g, right: r.g }, tips: { left: l.tip, right: r.tip }, last: 0, pose: null! };
    this.bodies.set(seat, b);
    return b;
  }

  set(seat: number, pose: Pose, now: number) {
    const b = this.body(seat);
    const first = !b.pose;
    b.pose = pose; b.last = now;
    if (first) this.update(now, 1);
  }

  drop(seat: number) {
    const b = this.bodies.get(seat);
    if (b) { this.group.remove(b.group); this.bodies.delete(seat); }
  }

  seats() { return [...this.bodies.keys()]; }
  /** Table-space head positions per seat (tests). */
  heads() { return Object.fromEntries([...this.bodies].map(([k, b]) => [k, b.head.position.toArray().map(v => Math.round(v * 1000) / 1000)])); }

  /** Ease toward the latest poses; `k` = 1 snaps. */
  update(now: number, k = 0.35) {
    for (const [seat, b] of this.bodies) {
      if (now - b.last > 4000) { this.drop(seat); continue; }
      const p = b.pose;
      b.head.position.lerp(new THREE.Vector3(...p.head[0]), k);
      b.head.quaternion.slerp(new THREE.Quaternion(...p.head[1]), k);
      for (const n of ['left', 'right'] as const) {
        const h = p.hands[n];
        b.hands[n].visible = h.on;
        b.hands[n].position.lerp(new THREE.Vector3(...h.tip), k);
        b.hands[n].quaternion.slerp(new THREE.Quaternion(...h.q), k);
        const m = b.tips[n].material as THREE.MeshStandardMaterial;
        m.emissiveIntensity = h.trig ? 1 : h.grip ? 0.6 : 0.2;
      }
    }
  }
}
