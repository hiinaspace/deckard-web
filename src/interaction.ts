import * as THREE from 'three';
import { CARD_T, CENTER, GRID_DZ, MAT, TABLE, cardWH } from './dims';
import { OneEuro3 } from './filter';
import { COUNTER_STEP_M, DIE, diePos, itemExtents, nearestDie } from './items';
import { dieQuat } from './itemview';
import { simulateRoll } from './dicesim';
import { HANDS, type HandName, type InputFrame } from './input';
import { gridHalfExtents, gridHit, gridLayout } from './layout';
import { apply, NOTE_MAX, NOTE_MIN, visibleCard, type Decklet, type Op, type Result, type TableState, type Where } from './table';
import { TUNE, tipOffset } from './tune';

// The interaction core. One `step` per frame runs, in order: input → table space, cursor
// filter, hover, gestures (releases then presses), held poses, the two-hand session, shake.
// Nothing else has its own per-frame loop. Everything here works in table space.

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const ONE = new THREE.Vector3(1, 1, 1);
/** Tabled orientation at yaw 0: face up, card top pointing away from the player. */
export const TABLE_BASE_Q = new THREE.Quaternion().setFromAxisAngle(X, -Math.PI / 2);
export const TAP_Q = new THREE.Quaternion().setFromAxisAngle(Z, -Math.PI / 2);
const FLIP_Y = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI);

/** A card to preview, and where it came from (for the tether line). */
export interface PreviewItem { hand: HandName; card: string; d: string; cell: number; face: 'top' | 'bottom' }

export interface Hover { d: string; face: 'top' | 'bottom'; cell: number; dist: number }

interface Pose { p: THREE.Vector3; q: THREE.Quaternion }

interface Held {
  d: string;
  mode: 'pinch' | 'grip';
  /** Grip-local → decklet transform (grip mode). */
  offset: THREE.Matrix4;
  /** Pinch on a tabled single waits one click-time to tell a tap from a pickup. */
  pending: boolean;
  downAt: number;
  downTip: THREE.Vector3;
  tween: { from: Pose; t0: number } | null;
  /** Pinch: auto-upright latched (Udon: enter within 20°, release past 30°). */
  upright: boolean;
  /**
   * Pinch, as in the Udon build: the card hangs rigidly off a cursor at the fingertip. The
   * cursor's rotation chases aimQ * tq (tq: hand-relative target, set by the lift tilt and the
   * upright latch) through a slerp filter, so turns are smoothed and the card keeps the pose it
   * was picked up in rather than snapping.
   */
  local: Pose | null;
  tq: THREE.Quaternion;
  cq: THREE.Quaternion | null;
  lifted: boolean;
  /** Pinch off a surface (a deck, a spread, the table): the tilt eases in with height above it. */
  lift: { flat: THREE.Quaternion; n: THREE.Vector3; tip0: THREE.Vector3; aim0: THREE.Quaternion } | null;
}

function newHeld(d: string, mode: 'pinch' | 'grip', offset: THREE.Matrix4, pending: boolean, now: number, tip: THREE.Vector3): Held {
  return { d, mode, offset, pending, downAt: now, downTip: tip.clone(), tween: null, upright: false, local: null, tq: new THREE.Quaternion(), cq: null, lifted: false, lift: null };
}

export interface HandRt {
  name: HandName;
  tracked: boolean;
  gripP: THREE.Vector3;
  gripQ: THREE.Quaternion;
  /** Pointing frame in table space; held cards are posed from this, not the grip. */
  aimQ: THREE.Quaternion;
  tipRaw: THREE.Vector3;
  tip: THREE.Vector3;
  filter: OneEuro3;
  trig: boolean;
  grip: boolean;
  trigDown: boolean;
  trigUp: boolean;
  gripDown: boolean;
  gripUp: boolean;
  hover: Hover | null;
  held: Held | null;
  flipPending: { d: string; t0: number } | null;
  touching: boolean;
  surfaceY: number;
  vel: THREE.Vector3;
  lastGripP: THREE.Vector3 | null;
  shakeDir: THREE.Vector3 | null;
  shakeFlips: number[];
  shakeCooldown: number;
  /** Last time the held card was upright-latched (shake-to-transform allows a little slack). */
  uprightAt: number;
  previewCard: string | null;
  previewSince: number;
}

interface Session { d: string; first: HandName; grid: boolean; committed: boolean; sep0: number; firstOffset: THREE.Matrix4; ticks: number; maxSep: number; /** The spread's plane: the deck's orientation when the spread began (Udon keeps it). */ q0?: THREE.Quaternion; /** Told the player a face-down deck won't spread. */ refused?: boolean }

export function poseOf(d: Decklet): Pose {
  return { p: new THREE.Vector3(...d.pos), q: new THREE.Quaternion(...d.quat) };
}

function writePose(d: Decklet, p: THREE.Vector3, q: THREE.Quaternion) {
  d.pos[0] = p.x; d.pos[1] = p.y; d.pos[2] = p.z;
  d.quat[0] = q.x; d.quat[1] = q.y; d.quat[2] = q.z; d.quat[3] = q.w;
}

export function deckletCells(d: Decklet) {
  return d.layout.kind === 'grid' ? gridLayout(d.cards.length, d.layout.w, d.layout.h, ...cardWH(d)) : [];
}

export function deckletExtents(d: Decklet) {
  if (d.kind) return itemExtents(d);
  const n = Math.max(d.cards.length, 1);
  const [w, h] = cardWH(d);
  if (d.layout.kind === 'grid') return { ...gridHalfExtents(deckletCells(d), w, h), thick: n * GRID_DZ };
  return { hx: w / 2, hy: h / 2, thick: n * CARD_T };
}

/** Visual (tap-rotated) local→table matrix. */
export function deckletMatrix(d: Decklet, out = new THREE.Matrix4()) {
  const q = new THREE.Quaternion(...d.quat);
  if (d.tapped) q.multiply(TAP_Q);
  return out.compose(new THREE.Vector3(...d.pos), q, ONE);
}

function ease(a: number) { return a * a * (3 - 2 * a); }

/** Orientation whose +Z faces `to` from `from`, with +Y as close to world up as possible. */
function facing(from: THREE.Vector3, to: THREE.Vector3) {
  const z = to.clone().sub(from).normalize();
  const x = new THREE.Vector3().crossVectors(Y, z);
  if (x.lengthSq() < 1e-6) x.set(1, 0, 0);
  x.normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** Tabled orientation with the decklet's top edge snapped to the nearest table axis. */
function tabledQuat(q: THREE.Quaternion) {
  const ly = Y.clone().applyQuaternion(q);
  let yaw = Math.atan2(-ly.x, -ly.z);
  yaw = Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2);
  return new THREE.Quaternion().setFromAxisAngle(Y, yaw).multiply(TABLE_BASE_Q);
}

export class Interaction {
  hands: Record<HandName, HandRt>;
  session: Session | null = null;
  /** Counter being set by the other hand's height (Udon: hold it, trigger with the other hand). */
  counterAdj: { d: string; hold: HandName; adj: HandName; v0: number; dy0: number } | null = null;
  /** Stroke being drawn on a held notecard: note-local u,v (0..10000) pairs. */
  stroke: { d: string; hand: HandName; pts: number[]; lastU: number; lastV: number } | null = null;
  /** A dice decklet was thrown from this pose (the view animates the flight). */
  onThrow: (d: string, from: Pose, path?: number[]) => void = () => {};
  headP = new THREE.Vector3(0, 0.45, 0.45);
  headQ = new THREE.Quaternion();
  onOp: (op: Op, r: Result) => void = () => {};
  onEvent: (msg: string) => void = () => {};
  private tableInv = new THREE.Matrix4();
  private tableQinv = new THREE.Quaternion();

  constructor(public state: TableState, private tableRoot: THREE.Object3D, public haptic: (h: HandName, amp: number, ms: number) => void) {
    const mk = (name: HandName): HandRt => ({
      name, tracked: false, gripP: new THREE.Vector3(), gripQ: new THREE.Quaternion(), aimQ: new THREE.Quaternion(), tipRaw: new THREE.Vector3(), tip: new THREE.Vector3(),
      filter: new OneEuro3(TUNE.filterMinCutoff, TUNE.filterBeta), trig: false, grip: false, trigDown: false, trigUp: false, gripDown: false, gripUp: false,
      hover: null, held: null, flipPending: null, touching: false, surfaceY: 0, vel: new THREE.Vector3(), lastGripP: null,
      shakeDir: null, shakeFlips: [], shakeCooldown: 0, uprightAt: -1e9, previewCard: null, previewSince: 0,
    });
    this.hands = { left: mk('left'), right: mk('right') };
  }

  /** Applies an op to the table: plain `apply` alone; the multiplayer replica when connected. */
  applier: (op: Op) => Result = op => apply(this.state, op);

  dispatch(op: Op): Result {
    const r = this.applier(op);
    this.onOp(op, r);
    return r;
  }

  heldBy(id: string): HandName | null {
    for (const h of HANDS) if (this.hands[h].held?.d === id) return h;
    return null;
  }

  /** Clear holds on decklets that no longer exist (after a load or clear). */
  reset() {
    this.session = null;
    this.counterAdj = null;
    this.stroke = null;
    for (const h of HANDS) {
      const r = this.hands[h];
      r.held = null; r.hover = null; r.flipPending = null; r.filter.reset();
    }
  }

  step(input: InputFrame, dt: number, now: number) {
    this.tableRoot.updateWorldMatrix(true, true);
    this.tableInv.copy(this.tableRoot.matrixWorld).invert();
    this.tableInv.decompose(new THREE.Vector3(), this.tableQinv, new THREE.Vector3());
    const m = new THREE.Matrix4().compose(input.headPos, input.headQuat, ONE).premultiply(this.tableInv);
    m.decompose(this.headP, this.headQ, new THREE.Vector3());

    for (const name of HANDS) this.readHand(this.hands[name], input.hands[name], dt);
    for (const name of HANDS) this.updateHover(this.hands[name]);
    for (const name of HANDS) this.releases(this.hands[name], now);
    for (const name of HANDS) this.presses(this.hands[name], now);
    for (const name of HANDS) this.updateHeld(this.hands[name], now, dt);
    this.updateSession();
    this.updateItems();
    for (const name of HANDS) this.updateShake(this.hands[name], dt, now);
    for (const name of HANDS) this.updatePreview(this.hands[name], now);
  }

  // ---- input -------------------------------------------------------------------------

  private readHand(h: HandRt, f: InputFrame['hands'][HandName], dt: number) {
    h.tracked = f.tracked;
    const m = new THREE.Matrix4().compose(f.gripPos, f.gripQuat, ONE).premultiply(this.tableInv);
    m.decompose(h.gripP, h.gripQ, new THREE.Vector3());
    h.aimQ.copy(this.tableQinv).multiply(f.aimQuat);
    if (f.tipPos) h.tipRaw.copy(f.tipPos).applyMatrix4(this.tableInv);
    else h.tipRaw.copy(tipOffset()).applyQuaternion(h.gripQ).add(h.gripP);
    h.filter.filter(h.tipRaw, dt, h.tip);
    if (h.lastGripP && dt > 0) h.vel.lerp(h.gripP.clone().sub(h.lastGripP).divideScalar(dt), 0.5);
    h.lastGripP = h.gripP.clone();
    const trig = f.tracked && f.trigger;
    const grip = f.tracked && f.grip;
    h.trigDown = trig && !h.trig; h.trigUp = !trig && h.trig;
    h.gripDown = grip && !h.grip; h.gripUp = !grip && h.grip;
    h.trig = trig; h.grip = grip;
    h.surfaceY = this.surfaceTopAt(h.tip.x, h.tip.z, null);
    h.touching = Math.abs(h.tip.x) <= TABLE.w / 2 && Math.abs(h.tip.z) <= TABLE.d / 2 && h.tip.y - h.surfaceY < TUNE.touchM;
  }

  // ---- geometry ----------------------------------------------------------------------

  /** Height of the highest tabled surface under (x, z), ignoring `skip`. */
  surfaceTopAt(x: number, z: number, skip: string | null) {
    let top = 0;
    const inv = new THREE.Matrix4();
    const p = new THREE.Vector3();
    for (const d of Object.values(this.state.decklets)) {
      if (!d.tabled || d.id === skip) continue;
      const e = deckletExtents(d);
      inv.copy(deckletMatrix(d)).invert();
      p.set(x, d.pos[1], z).applyMatrix4(inv);
      if (Math.abs(p.x) <= e.hx && Math.abs(p.y) <= e.hy) top = Math.max(top, d.pos[1] + e.thick);
    }
    return top;
  }

  hoverAt(tip: THREE.Vector3, exclude: string | null): Hover | null {
    let best: Hover | null = null;
    const inv = new THREE.Matrix4();
    const l = new THREE.Vector3();
    const m = TUNE.hoverMarginM;
    for (const d of Object.values(this.state.decklets)) {
      if (d.id === exclude) continue;
      const e = deckletExtents(d);
      inv.copy(deckletMatrix(d)).invert();
      l.copy(tip).applyMatrix4(inv);
      if (Math.abs(l.x) > e.hx + m || Math.abs(l.y) > e.hy + m) continue;
      let face: 'top' | 'bottom' = 'top';
      let dist: number;
      if (d.tabled) {
        if (l.z < -0.012 || l.z > e.thick + TUNE.hoverAboveM) continue;
        dist = Math.abs(l.z - e.thick);
      } else {
        if (l.z < -0.03 || l.z > e.thick + 0.03) continue;
        face = l.z >= e.thick / 2 ? 'top' : 'bottom';
        dist = face === 'top' ? Math.abs(l.z - e.thick) : Math.abs(l.z);
      }
      let cell = -1;
      if (d.layout.kind === 'grid') {
        cell = gridHit(deckletCells(d), l.x, l.y, m, ...cardWH(d));
        if (cell < 0) continue;
      }
      if (!best || dist < best.dist) best = { d: d.id, face, cell, dist };
    }
    return best;
  }

  /** The deck the other hand grips, if this tip is within reach of it (see TUNE.sessionReachM). */
  private reachHeld(h: HandRt): Hover | null {
    const o = this.other(h);
    const d = o.held?.mode === 'grip' ? this.state.decklets[o.held.d] : undefined;
    if (!d) return null;
    const e = deckletExtents(d);
    const l = h.tip.clone().applyMatrix4(deckletMatrix(d).invert());
    const r = TUNE.sessionReachM;
    if (Math.abs(l.x) > e.hx + r || Math.abs(l.y) > e.hy + r || l.z < -r || l.z > e.thick + r) return null;
    const face = l.z >= e.thick / 2 ? 'top' : 'bottom';
    return { d: d.id, face, cell: -1, dist: l.length() };
  }

  private updateHover(h: HandRt) {
    const prev = h.hover?.d;
    h.hover = h.tracked ? this.hoverAt(h.tip, h.held?.d ?? null) : null;
    if (h.tracked && !h.hover && !h.held) h.hover = this.reachHeld(h);
    if (h.hover && h.hover.d !== prev) this.haptic(h.name, 0.12, 8);
  }

  private other(h: HandRt) { return this.hands[h.name === 'left' ? 'right' : 'left']; }

  private gripMatrix(h: HandRt) { return new THREE.Matrix4().compose(h.gripP, h.gripQ, ONE); }

  private latchOffset(h: HandRt, d: Decklet) {
    const dm = new THREE.Matrix4().compose(new THREE.Vector3(...d.pos), new THREE.Quaternion(...d.quat), ONE);
    return this.gripMatrix(h).invert().multiply(dm);
  }

  // ---- gestures ----------------------------------------------------------------------

  private releases(h: HandRt, now: number) {
    if (h.trigUp && this.counterAdj?.adj === h.name) { this.counterAdj = null; this.onEvent('counter set'); return; }
    if (h.trigUp && this.stroke?.hand === h.name) { this.endStroke(now); return; }
    if (h.trigUp) {
      if (h.flipPending) {
        if (now - h.flipPending.t0 < TUNE.clickMs && this.dispatch({ t: 'flipFace', d: h.flipPending.d }).ok) {
          this.haptic(h.name, 0.5, 30);
          this.onEvent('flip face');
        }
        h.flipPending = null;
      }
      const held = h.held;
      if (held?.mode === 'pinch') {
        if (held.pending && now - held.downAt < TUNE.clickMs && h.tip.distanceTo(held.downTip) < TUNE.tapMoveM) {
          h.held = null;
          this.dispatch({ t: 'tap', d: held.d });
          this.haptic(h.name, 0.6, 40);
          this.onEvent('tap');
        } else if (held.pending) {
          h.held = null; // released while still undecided: leave it where it was
        } else this.release(h);
      }
    }
    if (h.gripUp && h.held?.mode === 'grip') {
      if (this.session && this.session.d === h.held.d) this.endSession(h);
      else this.release(h);
    }
  }

  private presses(h: HandRt, now: number) {
    const o = this.other(h);
    if (h.gripDown) {
      this.onEvent(`${h.name} grip down: hover=${h.hover?.d ?? '-'} held=${h.held ? `${h.held.d}/${h.held.mode}` : '-'} other=${o.held ? `${o.held.d}/${o.held.mode}` : '-'}`);
      if (h.held?.mode === 'pinch') {
        const d = this.state.decklets[h.held.d];
        if (d) {
          if (h.held.pending) this.liftOff(h, d, now);
          h.held.mode = 'grip';
          h.held.tween = null;
          h.held.offset = this.latchOffset(h, d);
        }
      } else if (!h.held && h.hover) {
        const d = this.state.decklets[h.hover.d];
        if (d && o.held?.d === d.id) { if (!d.kind || d.kind === 'note') this.startSession(h, o, d, now); }
        else if (d) this.grab(h, d, 'grip', now);
      }
    }
    if (h.trigDown && this.itemPress(h, o, now)) return;
    if (h.trigDown && !h.held && h.hover) {
      const d = this.state.decklets[h.hover.d];
      if (!d) return;
      if (d.kind) { if (d.kind !== 'bag') this.grab(h, d, 'pinch', now); return; }
      const otherHolds = o.held?.d === d.id;
      if (d.cards.length === 1) {
        if (otherHolds) h.flipPending = { d: d.id, t0: now };
        else this.grab(h, d, 'pinch', now);
        return;
      }
      if (otherHolds && this.session?.d === d.id) return;
      const at: Where = d.layout.kind === 'grid' ? h.hover.cell : h.hover.face === 'bottom' ? 'bottom' : 'top';
      this.drawInto(h, d, at, now);
    }
  }

  private drawInto(h: HandRt, src: Decklet, at: Where, now: number) {
    // Start the drawn card where it sat in the source, then tween it into the pinch.
    const e = deckletExtents(src);
    const m = deckletMatrix(src);
    let start: Pose;
    if (src.layout.kind === 'grid' && typeof at === 'number') {
      const c = deckletCells(src)[at];
      start = { p: new THREE.Vector3(c.x, c.y, at * GRID_DZ).applyMatrix4(m), q: new THREE.Quaternion(...src.quat) };
    } else {
      const z = at === 'bottom' ? 0 : e.thick;
      start = { p: new THREE.Vector3(0, 0, z).applyMatrix4(m), q: new THREE.Quaternion(...src.quat) };
    }
    // The card leaves looking as it did in the deck (a face-down library gives a face-down card);
    // the lift tilt then turns its front toward the drawer.
    const r = this.dispatch({ t: 'draw', from: src.id, at });
    if (!r.ok || !r.created) return;
    const d = this.state.decklets[r.created];
    writePose(d, start.p, start.q);
    h.held = newHeld(d.id, 'pinch', new THREE.Matrix4(), false, now, h.tip);
    this.attachPinch(h, d, true);
    this.haptic(h.name, 0.35, 20);
    this.onEvent('draw');
  }

  private grab(h: HandRt, d: Decklet, mode: 'pinch' | 'grip', now: number) {
    const pending = mode === 'pinch' && d.tabled;
    h.held = newHeld(d.id, mode, this.latchOffset(h, d), pending, now, h.tip);
    if (!pending) this.liftOff(h, d, now);
    this.haptic(h.name, 0.3, 20);
  }

  /** A held decklet leaves the table; a pinched card un-taps and tweens into the fingers. */
  private liftOff(h: HandRt, d: Decklet, now: number) {
    const held = h.held!;
    held.pending = false;
    if (d.tapped && held.mode === 'pinch') this.dispatch({ t: 'tap', d: d.id });
    const fromTable = d.tabled;
    d.tabled = false;
    if (held.mode === 'pinch') this.attachPinch(h, d, fromTable);
    void now;
  }

  /** Hang the decklet off the fingertip cursor where it is now (no jump). */
  private attachPinch(h: HandRt, d: Decklet, fromSurface = false) {
    const held = h.held!;
    held.tq.identity();
    held.cq = h.aimQ.clone();
    held.lifted = false;
    held.upright = false;
    held.local = this.localToCursor(h.tip, held.cq, poseOf(d));
    const flat = new THREE.Quaternion(...d.quat);
    held.lift = fromSurface ? { flat, n: Z.clone().applyQuaternion(flat), tip0: h.tip.clone(), aim0: h.aimQ.clone() } : null;
  }

  private localToCursor(p: THREE.Vector3, q: THREE.Quaternion, pose: Pose): Pose {
    const qi = q.clone().invert();
    return { p: pose.p.clone().sub(p).applyQuaternion(qi), q: qi.multiply(pose.q) };
  }

  /** Point the card (in world/table space) at `desired`, by moving the hand-relative target. */
  private setPinchTarget(h: HandRt, desired: THREE.Quaternion, aim = h.aimQ) {
    const held = h.held!;
    held.tq.copy(aim).invert().multiply(desired).multiply(held.local!.q.clone().invert());
  }

  private release(h: HandRt) {
    const held = h.held;
    h.held = null;
    if (!held) return;
    const d = this.state.decklets[held.d];
    if (!d) return;
    const hv = this.hoverAt(h.tip, d.id);
    if (this.counterAdj?.d === d.id) this.counterAdj = null;
    if (this.stroke?.d === d.id) this.stroke = null;
    const bag = hv && this.state.decklets[hv.d];
    if (bag?.kind === 'bag' && bag.bag === d.kind && !d.piece) {
      // Back in its bag: gone.
      this.dispatch({ t: 'remove', d: d.id });
      this.haptic(h.name, 0.35, 25);
      this.onEvent(`${d.kind} returned`);
      return;
    }
    if (d.kind === 'dice' && !d.piece && !hv && !h.touching && h.vel.length() > TUNE.throwSpeed) { this.throwDice(h, d); return; }
    if (hv) {
      const tgt = this.state.decklets[hv.d];
      const at: Where = tgt.layout.kind === 'grid' && hv.cell >= 0 ? hv.cell : tgt.tabled ? 'top' : hv.face;
      const singles = d.cards.length === 1 && d.layout.kind === 'stack' && tgt.cards.length === 1 && tgt.layout.kind === 'stack';
      if (this.dispatch({ t: 'merge', src: d.id, dst: tgt.id, at }).ok) {
        const w = this.fanWidth(tgt, singles);
        if (w !== null) this.dispatch({ t: 'setLayout', d: tgt.id, layout: { kind: 'grid', w, h: tgt.layout.kind === 'grid' ? tgt.layout.h : cardWH(tgt)[1] } });
        this.haptic(h.name, 0.4, 25);
        this.onEvent(`merge ${typeof at === 'number' ? 'into spread' : at}`);
        return;
      }
    }
    if (h.touching) {
      const n = Z.clone().applyQuaternion(new THREE.Quaternion(...d.quat));
      if (n.y < -0.3) this.dispatch({ t: 'turnOver', d: d.id });
      const at = new THREE.Vector3(...d.pos);
      const q = tabledQuat(new THREE.Quaternion(...d.quat));
      const y = this.placeHeight(d, at.x, at.z, q);
      this.dispatch({ t: 'place', d: d.id, pos: [at.x, y, at.z], quat: [q.x, q.y, q.z, q.w], tabled: true });
      this.haptic(h.name, 0.25, 20);
    } else {
      this.dispatch({ t: 'place', d: d.id, pos: [...d.pos], quat: [...d.quat], tabled: false });
    }
  }

  /**
   * Udon's AutoExpandGridBoundsForAdd: two single cards make a one-row fan, and a card added to a
   * one-row fan widens it (to ~0.8 card per card, up to 7) instead of squeezing the others, so
   * drawing into a held card fans out like a hand. Taller spreads reflow within their bounds.
   * Returns the new width, or null to leave the layout alone.
   */
  private fanWidth(d: Decklet, singles: boolean): number | null {
    const [CW, CH] = cardWH(d);
    const want = (n: number) => Math.max(CW * 1.51, CW * 0.8 * Math.min(n, 7));
    if (singles) return want(d.cards.length);
    if (d.layout.kind !== 'grid' || d.layout.h > CH * 1.5) return null;
    const w = Math.max(d.layout.w, want(d.cards.length));
    return w > d.layout.w + 1e-6 ? w : null;
  }

  /** Height to drop `d` at so it lands on top of whatever its footprint overlaps. */
  private placeHeight(d: Decklet, x: number, z: number, q: THREE.Quaternion) {
    const e = deckletExtents(d);
    const vq = q.clone();
    if (d.tapped) vq.multiply(TAP_Q);
    let top = 0;
    for (const [sx, sy] of [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const c = new THREE.Vector3(sx * e.hx * 0.9, sy * e.hy * 0.9, 0).applyQuaternion(vq);
      top = Math.max(top, this.surfaceTopAt(x + c.x, z + c.z, d.id));
    }
    return top + 0.0002;
  }

  // ---- held poses --------------------------------------------------------------------

  private updateHeld(h: HandRt, now: number, dt: number) {
    const held = h.held;
    if (!held) return;
    const d = this.state.decklets[held.d];
    if (!d) { h.held = null; return; }
    if (held.pending) {
      if (now - held.downAt >= TUNE.clickMs || h.tip.distanceTo(held.downTip) >= TUNE.tapMoveM) this.liftOff(h, d, now);
      else return;
    }
    if (this.session?.d === d.id) return;
    // A note being drawn on stays still, so only the drawing hand's wobble is left.
    if (this.stroke?.d === d.id) return;
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    if (held.mode === 'grip') {
      this.gripMatrix(h).multiply(held.offset).decompose(p, q, new THREE.Vector3());
    } else {
      if (!held.local) this.attachPinch(h, d);
      const target = h.aimQ.clone().multiply(held.tq);
      held.cq!.slerp(target, 1 - Math.pow(1 - TUNE.pinchRotFilter, dt * 90));
      q.copy(held.cq!).multiply(held.local!.q);
      p.copy(held.local!.p).applyQuaternion(held.cq!).add(h.tip);
      this.pinchGestures(h, d, p, q);
      q.copy(held.cq!).multiply(held.local!.q);
      p.copy(held.local!.p).applyQuaternion(held.cq!).add(h.tip);
    }
    if (held.tween) {
      const a = Math.min(1, (now - held.tween.t0) / TUNE.tweenMs);
      const k = ease(a);
      p.lerpVectors(held.tween.from.p, p, k);
      q.slerpQuaternions(held.tween.from.q, q, k);
      if (a >= 1) held.tween = null;
    }
    writePose(d, p, q);
    if (d.layout.kind === 'stack' && !held.tween && !d.kind) this.matchSeenSideHeld(h, d);
  }

  /** Udon's finger emulation: tilt toward the viewer on lifting off, then latch face-on. */
  private pinchGestures(h: HandRt, d: Decklet, p: THREE.Vector3, q: THREE.Quaternion) {
    const held = h.held!;
    const toHead = this.headP.clone().sub(p).normalize();
    const front = (r: THREE.Quaternion) => Z.clone().multiplyScalar(d.faceUp ? 1 : -1).applyQuaternion(r);
    if (!held.lifted && held.lift) {
      // The player turned the card face-on themselves during the peel-up: uprighting wins.
      const ang0 = THREE.MathUtils.radToDeg(front(q).angleTo(toHead));
      if (ang0 <= TUNE.uprightEnterDeg) { held.lifted = true; held.lift = null; }
    }
    if (!held.lifted) {
      // Udon's tilt-on-lift: 40° about the axis that turns the front toward the head, whichever
      // way shows more of it (a face-down card shows its back to the far side). Off a surface the
      // tilt eases in with height above it, so the card peels up rather than flipping.
      const flat = held.lift?.flat ?? q.clone();
      let axis = new THREE.Vector3().crossVectors(Z.clone().applyQuaternion(flat), toHead);
      if (axis.lengthSq() < 1e-6) axis = X.clone().applyQuaternion(this.headQ);
      axis.normalize();
      const rad = THREE.MathUtils.degToRad(TUNE.liftTiltDeg);
      const pos = new THREE.Quaternion().setFromAxisAngle(axis, rad).multiply(flat);
      const neg = new THREE.Quaternion().setFromAxisAngle(axis, -rad).multiply(flat);
      const tilted = front(pos).dot(toHead) >= front(neg).dot(toHead) ? pos : neg;
      let k = 1;
      if (held.lift) {
        const rise = Math.abs(h.tip.clone().sub(held.lift.tip0).dot(held.lift.n));
        k = THREE.MathUtils.smoothstep(rise / TUNE.liftTiltRangeM, 0, 1);
      }
      // Set relative to the hand as it was at pickup, so turning the wrist still turns the card
      // on top of the easing (it isn't world-locked while it peels up).
      this.setPinchTarget(h, flat.clone().slerp(tilted, k), held.lift?.aim0);
      if (k >= 1) { held.lifted = true; held.lift = null; }
      return;
    }
    const ang = THREE.MathUtils.radToDeg(front(q).angleTo(toHead));
    if (!held.upright && ang <= TUNE.uprightEnterDeg) {
      const f = facing(p, this.headP);
      if (!d.faceUp) f.multiply(FLIP_Y);
      this.setPinchTarget(h, f);
      held.upright = true;
    } else if (held.upright && ang >= TUNE.uprightExitDeg) {
      held.upright = false;
    }
  }

  /**
   * A held stack is whichever way up the player sees it (as setting it down upside down already
   * does): faces toward the head means face-up. turnOver relabels without changing the look, so
   * the hold re-latches to the new pose.
   */
  private matchSeenSideHeld(h: HandRt, d: Decklet) {
    const n = Z.clone().applyQuaternion(new THREE.Quaternion(...d.quat));
    const facingHead = n.dot(this.headP.clone().sub(new THREE.Vector3(...d.pos)).normalize());
    const seesFaces = d.faceUp ? facingHead > -0.3 : facingHead < -0.3;
    if (seesFaces === d.faceUp) return;
    if (!this.dispatch({ t: 'turnOver', d: d.id }).ok) return;
    const held = h.held!;
    if (held.mode === 'grip') held.offset = this.latchOffset(h, d);
    else held.local = this.localToCursor(h.tip, held.cq!, poseOf(d));
    for (const n of HANDS) {
      const o = this.hands[n];
      if (o !== h && o.held?.d === d.id && o.held.mode === 'grip') o.held.offset = this.latchOffset(o, d);
    }
    this.onEvent(`turned over ${d.id}: ${d.faceUp ? 'faces' : 'backs'} toward you`);
  }



  // ---- two-hand session --------------------------------------------------------------

  private startSession(h: HandRt, o: HandRt, d: Decklet, now: number) {
    const oh = o.held!;
    if (oh.pending) this.liftOff(o, d, now);
    oh.mode = 'grip';
    oh.tween = null;
    oh.offset = this.latchOffset(o, d);
    h.held = newHeld(d.id, 'grip', this.latchOffset(h, d), false, now, h.tip);
    const sep0 = this.hands.left.tip.distanceTo(this.hands.right.tip);
    const grid = d.layout.kind === 'grid' || d.kind === 'note';
    this.session = { d: d.id, first: o.name, grid, committed: grid, sep0, ticks: 0, maxSep: 0, firstOffset: oh.offset.clone() };
    this.onEvent(`session start ${d.id} (${d.cards.length} cards, ${d.faceUp ? 'face-up' : 'face-down'}) sep=${this.hands.left.tip.distanceTo(this.hands.right.tip).toFixed(3)}`);
    this.haptic(h.name, 0.3, 20);
  }

  private endSession(h: HandRt) {
    const s = this.session!;
    this.session = null;
    const d = this.state.decklets[s.d];
    h.held = null;
    this.onEvent(`session end by ${h.name}: maxSep=${s.maxSep.toFixed(3)} grid=${s.grid} committed=${s.committed}`);
    const r = this.other(h);
    if (!d || !r.held) return;
    if (s.grid && !s.committed) {
      // Let go before the commit point: the fan snaps back into a stack in the first hand's pose.
      this.toStack(s, d);
      this.haptic(r.name, 0.2, 15);
    }
    r.held.offset = this.latchOffset(r, d);
    if (d.kind === 'note') this.dispatch({ t: 'resizeNote', d: d.id, w: d.note!.w, h: d.note!.h, pos: [...d.pos] });
    else this.dispatch({ t: 'setLayout', d: d.id, layout: d.layout });
    this.haptic(h.name, 0.2, 15);
  }

  /**
   * A deck in the hands is whichever way up the player sees it: turned so its card faces point
   * at the head, a face-down deck becomes face-up (and the reverse), as setting it down upside
   * down already does. turnOver changes labels, not looks, so both hands re-latch to the new pose.
   */
  private matchSeenSide(s: Session, d: Decklet) {
    const n = Z.clone().applyQuaternion(new THREE.Quaternion(...d.quat));
    const toHead = this.headP.clone().sub(new THREE.Vector3(...d.pos)).normalize();
    const facing = n.dot(toHead); // > 0: the top (+Z) side faces the head
    const seesFaces = d.faceUp ? facing > -0.3 : facing < -0.3;
    if (seesFaces === d.faceUp) return;
    if (!this.dispatch({ t: 'turnOver', d: d.id }).ok) return;
    for (const n of HANDS) { const h = this.hands[n]; if (h.held?.d === d.id) h.held.offset = this.latchOffset(h, d); }
    s.firstOffset = this.hands[s.first].held!.offset.clone();
    this.onEvent(`turned over ${d.id}: ${d.faceUp ? 'faces' : 'backs'} toward you`);
  }

  /** Back to a stack in the first hand's grip, keeping that hand's original hold. */
  private toStack(s: Session, d: Decklet) {
    s.grid = false;
    s.q0 = undefined;
    d.layout = { kind: 'stack' };
    d.rev++;
    const p = new THREE.Vector3(); const q = new THREE.Quaternion();
    this.gripMatrix(this.hands[s.first]).multiply(s.firstOffset).decompose(p, q, new THREE.Vector3());
    writePose(d, p, q);
  }

  private updateSession() {
    const s = this.session;
    if (!s) return;
    const d = this.state.decklets[s.d];
    if (!d) { this.session = null; return; }
    const L = this.hands.left.tip;
    const R = this.hands.right.tip;
    if (d.kind === 'note') {
      // Udon's notecard resize: a rectangle between the hands, in the card's own plane.
      s.q0 ??= new THREE.Quaternion(...d.quat);
      const x = X.clone().applyQuaternion(s.q0), y = Y.clone().applyQuaternion(s.q0);
      const span = R.clone().sub(L);
      const c = (v: number) => Math.max(NOTE_MIN, Math.min(NOTE_MAX, v));
      d.note!.w = c(Math.abs(span.dot(x)));
      d.note!.h = c(Math.abs(span.dot(y)));
      d.rev++;
      writePose(d, L.clone().add(R).multiplyScalar(0.5), s.q0);
      return;
    }
    const sep = L.distanceTo(R);
    s.maxSep = Math.max(s.maxSep, sep);
    const pull = sep - s.sep0;
    if (!s.grid && pull > TUNE.spreadStartM * 0.5) this.matchSeenSide(s, d);
    const canGrid = d.faceUp && d.cards.length > 1;
    if (!s.grid && !canGrid && pull > TUNE.spreadCommitM && !s.refused && d.cards.length > 1) {
      // Deckard rule: a face-down deck doesn't spread (turn it face-up to search). Say so with a
      // double buzz instead of silently doing nothing.
      s.refused = true;
      for (const n of HANDS) { this.haptic(n, 0.7, 40); setTimeout(() => this.haptic(n, 0.7, 40), 120); }
      this.onEvent('spread refused: deck is face-down');
    }
    if (!s.committed) {
      if (!s.grid && canGrid && pull > TUNE.spreadStartM) {
        s.grid = true; // tentative: follows the hands, snaps back on release
        s.ticks = 0;
        this.haptic('left', 0.15, 10); this.haptic('right', 0.15, 10);
      } else if (s.grid && pull < TUNE.spreadStartM * 0.6) {
        this.toStack(s, d);
      }
      if (s.grid) {
        // Rising ticks while pulling toward the commit point, then a firm click when it holds.
        const k = Math.floor(3 * (pull - TUNE.spreadStartM) / (TUNE.spreadCommitM - TUNE.spreadStartM));
        if (k > s.ticks && k < 3) { s.ticks = k; this.haptic('left', 0.15 + 0.1 * k, 10); this.haptic('right', 0.15 + 0.1 * k, 10); }
        // Commit only clear of the collapse distance, or it would collapse straight back.
        if (pull >= TUNE.spreadCommitM && sep >= TUNE.collapseM + 0.04) {
          s.committed = true;
          this.haptic('left', 0.6, 35); this.haptic('right', 0.6, 35);
          this.onEvent('spread');
        }
      }
    } else if (sep < TUNE.collapseM) {
      this.toStack(s, d);
      s.committed = false;
      s.sep0 = sep; // pulling apart again starts a new fan from here
      this.haptic('left', 0.3, 20); this.haptic('right', 0.3, 20);
      this.onEvent('collapse');
    }
    if (!s.grid) {
      const first = this.hands[s.first];
      const p = new THREE.Vector3(); const q = new THREE.Quaternion();
      this.gripMatrix(first).multiply(first.held!.offset).decompose(p, q, new THREE.Vector3());
      writePose(d, p, q);
      return;
    }
    // Spread: a rectangle between the hands in the deck's own plane, as it was held when the
    // spread began (Udon projects the cursors into the decklet's frame and keeps its rotation).
    s.q0 ??= new THREE.Quaternion(...d.quat);
    const q = s.q0;
    const mid = L.clone().add(R).multiplyScalar(0.5);
    const x = X.clone().applyQuaternion(q), y = Y.clone().applyQuaternion(q);
    const span = R.clone().sub(L);
    const width = Math.abs(span.dot(x));
    const height = Math.abs(span.dot(y));
    if (d.layout.kind !== 'grid') d.rev++;
    const [CW, CH] = cardWH(d);
    d.layout = { kind: 'grid', w: width + CW * 0.5, h: height + CH };
    d.tapped = false;
    writePose(d, mid, q);
  }

  // ---- items: bags, dice, counters, notecards ---------------------------------------

  /** Trigger presses that belong to items. True when handled (the card logic then stays out). */
  private itemPress(h: HandRt, o: HandRt, now: number): boolean {
    const held = o.held && this.state.decklets[o.held.d];
    // The other hand holds a counter: this trigger sets it by height (Udon), wherever the hand is.
    if (!h.held && held?.kind === 'counter') {
      this.counterAdj = { d: held.id, hold: o.name, adj: h.name, v0: held.counter ?? 0, dy0: h.tip.y - o.tip.y };
      this.haptic(h.name, 0.3, 15);
      this.onEvent('counter adjust');
      return true;
    }
    // The other hand holds a notecard and this fingertip is on it: draw.
    if (!h.held && held?.kind === 'note') {
      const uv = this.noteUV(held, h.tip, 0.02);
      if (uv) {
        this.stroke = { d: held.id, hand: h.name, pts: [uv[0], uv[1]], lastU: uv[0], lastV: uv[1] };
        this.haptic(h.name, 0.2, 10);
        return true;
      }
    }
    const hv = h.hover && this.state.decklets[h.hover.d];
    if (!hv) return false;
    if (hv.kind === 'bag' && !h.held) { this.fromBag(h, hv, now); return true; }
    if (hv.kind === 'dice') {
      const l = h.tip.clone().applyMatrix4(deckletMatrix(hv).invert());
      const i = nearestDie(hv, l.x, l.y);
      const mine = h.held && this.state.decklets[h.held.d];
      if (mine?.kind === 'dice' && mine.id !== hv.id) {
        // Holding dice: pluck the die under the finger into them.
        if (this.dispatch({ t: 'moveDie', from: hv.id, die: hv.dice![i].id, to: mine.id }).ok) { this.haptic(h.name, 0.35, 20); this.onEvent('die added'); }
        else this.haptic(h.name, 0.5, 60);
        return true;
      }
      if (!h.held && hv.dice!.length > 1) {
        // Pluck one die out into its own decklet, in the fingers.
        const m = deckletMatrix(hv);
        const sl = diePos(hv, i);
        const p = new THREE.Vector3(sl.x, sl.y, 0).applyMatrix4(m);
        const r = this.dispatch({ t: 'moveDie', from: hv.id, die: hv.dice![i].id, pos: [p.x, p.y, p.z], quat: [...hv.quat] });
        if (r.ok && r.created) {
          const nd = this.state.decklets[r.created];
          nd.tabled = hv.tabled;
          this.grab(h, nd, 'pinch', now);
          this.onEvent('die plucked');
        }
        return true;
      }
    }
    return false;
  }

  /** A fresh item from a bag, straight into the fingers (notes face the player, as in Udon). */
  private fromBag(h: HandRt, bag: Decklet, now: number) {
    const kind = bag.bag!;
    if (Object.values(this.state.decklets).filter(x => x.kind === kind).length >= (kind === 'note' ? 10 : kind === 'counter' ? 20 : 30)) {
      this.haptic(h.name, 0.5, 60); this.onEvent(`${kind} limit`); return;
    }
    // Notes face you (Udon); everything else comes out square to its bag.
    const q = kind === 'note' ? facing(h.tip, this.headP) : new THREE.Quaternion(...bag.quat);
    const r = this.dispatch({ t: 'spawnItem', kind, pos: [h.tip.x, h.tip.y + 0.01, h.tip.z], quat: [q.x, q.y, q.z, q.w], tabled: false });
    if (!r.ok || !r.created) return;
    const d = this.state.decklets[r.created];
    h.held = newHeld(d.id, 'pinch', new THREE.Matrix4(), false, now, h.tip);
    this.attachPinch(h, d, false);
    h.held.lifted = true; // no tilt: it is already where it should be
    this.haptic(h.name, 0.35, 20);
    this.onEvent(`${kind} from bag`);
  }

  /**
   * A dice throw. With the physics engine loaded, the dice fly from the hand with its release
   * velocity and a random spin, bounce off the table and its edges and settle; the roll op takes
   * the outcome and the recorded flight. Without it (still loading), Udon's throw: the release
   * direction picks a line across the middle of the mat and the faces are random.
   */
  private throwDice(h: HandRt, d: Decklet) {
    const from = poseOf(d);
    const m = deckletMatrix(d);
    const dq = new THREE.Quaternion(...d.quat);
    const starts = d.dice!.map((x, i) => {
      const s = diePos(d, i);
      return { p: new THREE.Vector3(s.x, s.y, DIE / 2).applyMatrix4(m), q: dq.clone().multiply(dieQuat(x.v, x.yaw)) };
    });
    const sim = simulateRoll(starts, h.vel);
    if (sim) {
      if (!this.dispatch({ t: 'roll', d: d.id, pos: sim.pos, quat: sim.quat, dice: sim.dice, path: sim.path }).ok) return;
      this.onThrow(d.id, from, sim.path);
    } else {
      const dir = new THREE.Vector2(h.vel.x, h.vel.z);
      const o = new THREE.Vector2(d.pos[0], d.pos[2]);
      const c = new THREE.Vector2(CENTER.x, CENTER.z);
      const hw = MAT.w * 0.25, hd = MAT.d * 0.25;
      let target: THREE.Vector2 | null = null;
      if (dir.lengthSq() > 1e-6) {
        dir.normalize();
        // Slab intersection of the ray with the middle rectangle of the mat.
        let t0 = -Infinity, t1 = Infinity;
        for (const [oc, dc, lim] of [[o.x - c.x, dir.x, hw], [o.y - c.y, dir.y, hd]] as const) {
          if (Math.abs(dc) < 1e-9) { if (Math.abs(oc) > lim) { t0 = Infinity; } continue; }
          const a = (-lim - oc) / dc, b = (lim - oc) / dc;
          t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
        }
        if (t1 > Math.max(t0, 0)) {
          const a = Math.max(t0, 0);
          target = o.clone().addScaledVector(dir, a + (t1 - a) * (0.15 + Math.random() * 0.7));
        }
      }
      target ??= new THREE.Vector2(c.x + (Math.random() - 0.5) * 2 * hw, c.y + (Math.random() - 0.5) * 2 * hd);
      const q = new THREE.Quaternion().setFromAxisAngle(Y, Math.random() * Math.PI * 2).multiply(new THREE.Quaternion().setFromAxisAngle(X, -Math.PI / 2));
      if (!this.dispatch({ t: 'roll', d: d.id, pos: [target.x, 0.0002, target.y], quat: [q.x, q.y, q.z, q.w] }).ok) return;
      this.onThrow(d.id, from);
    }
    this.haptic(h.name, 0.5, 40);
    this.onEvent(`dice thrown${sim ? ' (physics)' : ''}: ${this.state.decklets[d.id]?.dice!.map(x => x.v).join(' ')}`);
  }

  /** Note-local u,v (0..10000) under a fingertip within `reach` of the card's plane, or null. */
  noteUV(d: Decklet, tip: THREE.Vector3, reach: number): [number, number] | null {
    const l = tip.clone().applyMatrix4(deckletMatrix(d).invert());
    const { w, h } = d.note!;
    if (Math.abs(l.x) > w / 2 + 0.005 || Math.abs(l.y) > h / 2 + 0.005 || Math.abs(l.z) > reach) return null;
    // Strokes are drawn on the front; a face-down note's front is its -Z side, mirrored in x.
    const u = (d.faceUp ? l.x : -l.x) / w + 0.5;
    const v = 0.5 - l.y / h;
    return [Math.round(Math.max(0, Math.min(1, u)) * 10000), Math.round(Math.max(0, Math.min(1, v)) * 10000)];
  }

  private endStroke(now: number) {
    const st = this.stroke!;
    this.stroke = null;
    // The note was frozen while drawing: ease it back into the holding hand.
    const holder = HANDS.map(n => this.hands[n]).find(x => x.held?.d === st.d);
    const nd = this.state.decklets[st.d];
    if (holder?.held && nd) holder.held.tween = { t0: now, from: poseOf(nd) };
    let pts = st.pts;
    // Udon keeps at most 128 points per stroke, evenly picked.
    const n = pts.length / 2;
    if (n > 128) {
      const out: number[] = [];
      for (let i = 0; i < 128; i++) { const k = Math.round(i * (n - 1) / 127); out.push(pts[2 * k], pts[2 * k + 1]); }
      pts = out;
    }
    if (pts.length === 2) pts = [pts[0], pts[1], pts[0] + 1, pts[1]]; // a dot
    if (this.dispatch({ t: 'stroke', d: st.d, pts }).ok) this.onEvent('stroke');
  }

  private updateItems() {
    const ca = this.counterAdj;
    if (ca) {
      const d = this.state.decklets[ca.d];
      if (!d || this.hands[ca.hold].held?.d !== ca.d) this.counterAdj = null;
      else {
        const dy = this.hands[ca.adj].tip.y - this.hands[ca.hold].tip.y - ca.dy0;
        const v = ca.v0 + Math.trunc(dy / COUNTER_STEP_M);
        if (v !== d.counter) {
          this.dispatch({ t: 'setCounter', d: d.id, value: v });
          this.haptic(ca.hold, 0.6, 30);
        }
      }
    }
    const st = this.stroke;
    if (st) {
      const d = this.state.decklets[st.d];
      if (!d || !this.hands[st.hand].trig) { this.stroke = null; return; }
      const uv = this.noteUV(d, this.hands[st.hand].tip, 0.04);
      if (uv && Math.hypot((uv[0] - st.lastU) * d.note!.w, (uv[1] - st.lastV) * d.note!.h) > 10000 * 0.001) {
        st.pts.push(uv[0], uv[1]); st.lastU = uv[0]; st.lastV = uv[1];
      }
    }
  }

  private faces(card: string) {
    const c = this.state.cards[card];
    return (c && this.state.defs[c.def]?.faces.length) ?? 1;
  }

  // ---- shake to shuffle --------------------------------------------------------------

  private updateShake(h: HandRt, _dt: number, now: number) {
    const held = h.held;
    const d = held && this.state.decklets[held.d];
    if (held?.upright) h.uprightAt = now;
    // Shake a held single double-faced card that is (or just was) upright to transform it;
    // shake a gripped stack to shuffle it.
    const transform = !!held && !!d && !d.kind && d.cards.length === 1 && now - h.uprightAt < 600 && this.faces(d.cards[0]) > 1;
    const shuffle = !!held && held.mode === 'grip' && !!d && !d.kind && d.cards.length >= 2;
    if (!held || !d || (!transform && !shuffle) || this.session) {
      h.shakeFlips.length = 0; h.shakeDir = null;
      return;
    }
    if (h.vel.length() > TUNE.shakeSpeed) {
      const dir = h.vel.clone().normalize();
      if (h.shakeDir && dir.dot(h.shakeDir) < -0.3) h.shakeFlips.push(now);
      h.shakeDir = dir;
    }
    h.shakeFlips = h.shakeFlips.filter(t => now - t < TUNE.shakeWindowMs);
    if (h.shakeFlips.length >= TUNE.shakeReversals && now > h.shakeCooldown) {
      if (transform) {
        this.dispatch({ t: 'flipFace', d: d.id });
        this.haptic(h.name, 0.6, 50);
        this.onEvent('transform (shake)');
      } else {
        this.dispatch({ t: 'shuffle', d: d.id });
        this.haptic(h.name, 0.8, 80);
        this.onEvent('shuffle');
      }
      h.shakeFlips.length = 0;
      h.shakeCooldown = now + 1000;
    }
  }

  // ---- preview -----------------------------------------------------------------------

  private updatePreview(h: HandRt, now: number) {
    let card: string | null = null;
    if (h.hover && !h.held && h.vel.length() < TUNE.previewMaxSpeed) {
      const d = this.state.decklets[h.hover.d];
      if (d) card = visibleCard(this.state, d, h.hover.face, h.hover.cell);
    }
    if (card !== h.previewCard) { h.previewCard = card; h.previewSince = now; }
  }

  /** Cards to preview now, at most one per hand, de-duplicated. */
  previews(now: number): PreviewItem[] {
    const out: PreviewItem[] = [];
    for (const name of HANDS) {
      const h = this.hands[name];
      if (h.previewCard && h.hover && now - h.previewSince >= TUNE.previewDelayMs && !out.some(o => o.card === h.previewCard)) {
        out.push({ hand: name, card: h.previewCard, d: h.hover.d, cell: h.hover.cell, face: h.hover.face });
      }
    }
    return out;
  }
}
