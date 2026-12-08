// Multiplayer table sync, host-authoritative (libregloom's shape, adapted to an op log).
//
// The host's table is the truth. It applies its own ops directly and every guest's op in arrival
// order, then broadcasts each one (with who sent it and its random seed) to all guests. A guest
// applies its own ops at once to a predicted table, so its hands never wait on the network, and
// keeps them as pending until the host's echo comes back; its table is then the confirmed table
// plus whatever is still pending. Ops carry their own seed and each seat makes ids from its own
// counter, so a prediction and the host's application agree unless another player's op got in
// first (both draw the top card: the second gets the next one down).
//
// Continuous motion (heads, hands and whatever they hold) is not in the log: every peer streams
// its pose about 20 times a second, and the host relays guests' poses to the other guests.

import { applyAs, type Op, type Result, type TableState } from '../table';
import type { Connect, Link } from './link';

export const MAX_SEATS = 4;
/** Seat k sits this far round the table from seat 0 (which is on the +Z side). */
export const SEAT_YAW = [0, Math.PI, Math.PI / 2, -Math.PI / 2];

type V3 = [number, number, number];
type Q4 = [number, number, number, number];
export interface HandPose { on: boolean; tip: V3; q: Q4; trig: boolean; grip: boolean }
/** One peer's motion, in table space. `held`: decklets in its hands, with their poses. */
export interface Pose { head: [V3, Q4]; hands: { left: HandPose; right: HandPose }; held: [string, V3, Q4][] }

export type Msg =
  | { k: 'hello' }
  | { k: 'full' }
  | { k: 'welcome'; seat: number; state: TableState }
  | { k: 'op'; id: number; op: Op; rnd: number }
  | { k: 'opd'; by: number; id: number; op: Op; rnd: number; ok: boolean }
  | { k: 'pose'; seat: number; pose: Pose };

export interface SyncEvents {
  /** The table was replaced (joined, or the host loaded a new one). */
  reset(state: TableState): void;
  /** Another seat's op landed on this table (sounds, dice flights). */
  remoteOp(op: Op, by: number): void;
  pose(seat: number, pose: Pose): void;
  seats(seats: number[]): void;
  status(msg: string): void;
}

const rnd32 = () => crypto.getRandomValues(new Uint32Array(1))[0];

/** Replace `into`'s contents with `from`'s, keeping the object (the interaction layer holds it). */
function replaceContents(into: TableState, from: TableState) {
  for (const k of Object.keys(into)) delete (into as unknown as Record<string, unknown>)[k];
  Object.assign(into, from);
}

export interface Sync {
  readonly role: 'host' | 'guest';
  readonly seat: number;
  readonly state: TableState;
  dispatch(op: Op): Result;
  sendPose(pose: Pose): void;
  /** The local table was replaced wholesale (host only: load, clear). */
  replace(state: TableState): void;
  connect: Connect;
  peers(): number[];
}

export class Host implements Sync {
  readonly role = 'host';
  readonly seat = 0;
  private guests = new Map<number, Link>();

  constructor(public state: TableState, private ev: SyncEvents) {}

  peers() { return [...this.guests.keys()]; }

  dispatch(op: Op): Result {
    const rnd = rnd32();
    const r = applyAs(this.state, op, { by: 0, rnd });
    if (r.ok) this.broadcast({ k: 'opd', by: 0, id: 0, op, rnd, ok: true });
    return r;
  }

  sendPose(pose: Pose) { this.broadcast({ k: 'pose', seat: 0, pose }); }

  replace(state: TableState) {
    this.state = state;
    for (const [seat, link] of this.guests) link.send({ k: 'welcome', seat, state } satisfies Msg);
  }

  private broadcast(m: Msg, except = -1) {
    for (const [seat, link] of this.guests) if (seat !== except) link.send(m);
  }

  connect: Connect = link => {
    let seat = -1;
    return {
      receive: packet => {
        const m = packet as Msg;
        if (m?.k === 'hello' && seat < 0) {
          for (let s = 1; s < MAX_SEATS; s++) if (!this.guests.has(s)) { seat = s; break; }
          if (seat < 0) { link.send({ k: 'full' } satisfies Msg); link.close(); return; }
          this.guests.set(seat, link);
          link.send({ k: 'welcome', seat, state: this.state } satisfies Msg);
          this.ev.seats(this.peers());
          this.ev.status(`Seat ${seat + 1} joined.`);
          return;
        }
        if (seat < 0 || this.guests.get(seat) !== link) return;
        if (m?.k === 'op' && Number.isSafeInteger(m.id) && m.op && typeof m.op.t === 'string') {
          let r: Result;
          try { r = applyAs(this.state, m.op, { by: seat, rnd: m.rnd >>> 0 }); } catch (e) { r = { ok: false, why: String(e) }; }
          // Everyone gets the echo: the sender to settle its prediction, the rest only if it landed.
          this.broadcast({ k: 'opd', by: seat, id: m.id, op: m.op, rnd: m.rnd, ok: r.ok });
          if (r.ok) this.ev.remoteOp(m.op, seat);
        } else if (m?.k === 'pose' && m.pose) {
          this.ev.pose(seat, m.pose);
          this.broadcast({ k: 'pose', seat, pose: m.pose }, seat);
        }
      },
      closed: () => {
        if (seat >= 0 && this.guests.get(seat) === link) {
          this.guests.delete(seat);
          this.ev.seats(this.peers());
          this.ev.status(`Seat ${seat + 1} left.`);
        }
      },
    };
  };
}

export class Guest implements Sync {
  readonly role = 'guest';
  seat = -1;
  private host: Link | null = null;
  private confirmed: TableState | null = null;
  private pending: { id: number; op: Op; rnd: number }[] = [];
  private nextOp = 1;
  private others = new Set<number>();

  constructor(public state: TableState, private ev: SyncEvents) {}

  peers() { return [0, ...this.others].filter(s => s !== this.seat); }

  dispatch(op: Op): Result {
    if (this.seat < 0 || !this.host) return { ok: false, why: 'not connected' };
    const rnd = rnd32();
    const r = applyAs(this.state, op, { by: this.seat, rnd });
    if (r.ok) {
      const id = this.nextOp++;
      this.pending.push({ id, op, rnd });
      this.host.send({ k: 'op', id, op, rnd } satisfies Msg);
    }
    return r;
  }

  sendPose(pose: Pose) { this.host?.send({ k: 'pose', seat: this.seat, pose } satisfies Msg); }

  replace() { /* only the host replaces the table */ }

  /** Ops still waiting for the host (tests, debug). */
  get unconfirmed() { return this.pending.length; }

  private rebuild() {
    const t = structuredClone(this.confirmed!);
    for (const p of this.pending) applyAs(t, p.op, { by: this.seat, rnd: p.rnd });
    replaceContents(this.state, t);
  }

  connect: Connect = link => {
    link.send({ k: 'hello' } satisfies Msg);
    return {
      receive: packet => {
        const m = packet as Msg;
        if (m?.k === 'welcome') {
          if (this.host && this.host !== link) return;
          this.host = link;
          this.seat = m.seat;
          this.confirmed = structuredClone(m.state);
          this.pending = [];
          replaceContents(this.state, structuredClone(m.state));
          this.ev.reset(this.state);
          this.ev.seats(this.peers());
          this.ev.status(`Joined: you are seat ${m.seat + 1}.`);
          return;
        }
        if (m?.k === 'full') { this.ev.status('That table is full.'); return; }
        if (link !== this.host || !this.confirmed) return;
        if (m.k === 'opd') {
          if (m.ok) applyAs(this.confirmed, m.op, { by: m.by, rnd: m.rnd >>> 0 });
          if (m.by === this.seat) this.pending = this.pending.filter(p => p.id !== m.id);
          this.rebuild();
          if (m.ok && m.by !== this.seat) this.ev.remoteOp(m.op, m.by);
        } else if (m.k === 'pose' && m.seat !== this.seat) {
          if (!this.others.has(m.seat)) { this.others.add(m.seat); this.ev.seats(this.peers()); }
          this.ev.pose(m.seat, m.pose);
        }
      },
      closed: () => {
        if (link === this.host) { this.host = null; this.ev.status('Lost the host.'); }
      },
    };
  };
}

/**
 * Two in-page ends joined by a fake wire: packets go through JSON (as on a data channel) and
 * arrive after `lagMs`, in order. For the mirror match and tests.
 */
export function loopback(a: Connect, b: Connect, lagMs = 0) {
  let open = true;
  const ends: { receive(p: unknown): void; closed(): void }[] = [];
  const wire = (to: number): Link => ({
    send(packet) {
      if (!open) return;
      const text = JSON.stringify(packet);
      const deliver = () => { if (open) ends[to]?.receive(JSON.parse(text)); };
      if (lagMs > 0) setTimeout(deliver, lagMs); else queueMicrotask(deliver);
    },
    close() { if (open) { open = false; ends.forEach(e => e.closed()); } },
  });
  // b's link sends to a (index 0) and vice versa. Connect a first: b's hello is queued after it.
  ends[0] = a(wire(1));
  ends[1] = b(wire(0));
  return () => wire(0).close();
}
