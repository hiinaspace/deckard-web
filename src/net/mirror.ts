// Mirror match: a second player in this page, sitting across the table, whose hands are yours
// turned half round the table. It runs its own interaction layer on its own (predicted) table
// and talks to this page's host through the same sync protocol as a remote guest, over an
// in-page wire with optional lag, so the whole multiplayer path runs with one headset.

import * as THREE from 'three';
import { HANDS, type InputFrame } from '../input';
import { Interaction } from '../interaction';
import { emptyTable, type Op, type Quat4, type TableState, type Vec3 } from '../table';
import { Guest, loopback, type Host, type Pose, type SyncEvents } from './sync';
import { turnPoint } from '../seats';

const HALF = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

/** A pose for the wire from an interaction layer's hands and held decklets (table space). */
export function poseOf(ix: Interaction): Pose {
  const hand = (n: 'left' | 'right') => {
    const h = ix.hands[n];
    return { on: h.tracked, tip: h.tip.toArray() as Vec3, q: h.aimQ.toArray() as Quat4, trig: h.trig, grip: h.grip };
  };
  const held: Pose['held'] = [];
  for (const n of HANDS) {
    const d = ix.hands[n].held && ix.state.decklets[ix.hands[n].held!.d];
    if (d && !held.some(x => x[0] === d.id)) held.push([d.id, [...d.pos], [...d.quat]]);
  }
  return { head: [ix.headP.toArray() as Vec3, ix.headQ.toArray() as Quat4], hands: { left: hand('left'), right: hand('right') }, held };
}

export class Mirror {
  readonly state: TableState = emptyTable();
  readonly guest: Guest;
  readonly ix: Interaction;
  private stop: () => void;
  private lastPose = 0;
  private dealt = false;

  constructor(host: Host, lagMs: number, private onEvent: (msg: string) => void) {
    const ev: SyncEvents = {
      reset: () => { this.ix.reset(); if (!this.dealt) { this.dealt = true; queueMicrotask(() => this.dealCopies()); } },
      remoteOp: () => {},
      pose: () => {},
      seats: () => {},
      status: msg => onEvent(`mirror: ${msg}`),
    };
    this.guest = new Guest(this.state, ev);
    // Identity table root: the frames fed in below are already in table space.
    this.ix = new Interaction(this.state, new THREE.Object3D(), () => {});
    this.ix.applier = op => this.guest.dispatch(op);
    this.stop = loopback(host.connect, this.guest.connect, lagMs);
  }

  /** Copies of the host's decks, turned half round onto the mirror's side of the table. */
  private dealCopies() {
    const s = this.state;
    for (const d of Object.values(s.decklets)) {
      if (d.kind || !d.cards.length || (s.cards[d.cards[0]]?.owner ?? 0) !== 0) continue;
      const keys = d.cards.map(c => s.cards[c].def);
      const defs = [...new Set(keys)].map(k => s.defs[k]);
      const q = HALF.clone().multiply(new THREE.Quaternion(...d.quat));
      const p = turnPoint(new THREE.Vector3(...d.pos), Math.PI);
      const op: Op = { t: 'spawn', defs, deck: keys, faceUp: d.faceUp, pos: p.toArray() as Vec3, quat: q.toArray() as Quat4, tabled: d.tabled };
      this.guest.dispatch(op);
    }
    this.onEvent('mirror: dealt copies of your decks');
  }

  /** Your input this frame, already in table space; the mirror acts on it turned half round. */
  step(local: InputFrame, dt: number, now: number) {
    const turn = (p: THREE.Vector3) => turnPoint(p.clone(), Math.PI);
    const f: InputFrame = {
      headPos: turn(local.headPos), headQuat: HALF.clone().multiply(local.headQuat),
      hands: {
        left: { ...local.hands.left, gripPos: turn(local.hands.left.gripPos), gripQuat: HALF.clone().multiply(local.hands.left.gripQuat), aimQuat: HALF.clone().multiply(local.hands.left.aimQuat), tipPos: local.hands.left.tipPos && turn(local.hands.left.tipPos), menu: false },
        right: { ...local.hands.right, gripPos: turn(local.hands.right.gripPos), gripQuat: HALF.clone().multiply(local.hands.right.gripQuat), aimQuat: HALF.clone().multiply(local.hands.right.aimQuat), tipPos: local.hands.right.tipPos && turn(local.hands.right.tipPos), menu: false },
      },
    };
    if (this.guest.seat < 0) return;
    this.ix.step(f, dt, now);
    if (now - this.lastPose >= 50) { this.lastPose = now; this.guest.sendPose(poseOf(this.ix)); }
  }

  close() { this.stop(); }
}
