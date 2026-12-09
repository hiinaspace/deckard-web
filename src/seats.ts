import * as THREE from 'three';
import { CENTER } from './dims';

// Seats round the shared table. Table space is seat 0's frame; seat k sits SEAT_YAW[k] round
// the table's centre from seat 0, so "the same spot on my side" for seat k is seat 0's spot
// turned that far about CENTER.

export const SEAT_YAW = [0, Math.PI, Math.PI / 2, -Math.PI / 2];
const Y = new THREE.Vector3(0, 1, 0);
export const seatYaw = (seat: number) => SEAT_YAW[((seat % SEAT_YAW.length) + SEAT_YAW.length) % SEAT_YAW.length];

/** Seat 0's (x, z) turned round to `seat`'s side. */
export function seatPoint(seat: number, x: number, z: number): [number, number] {
  const a = seatYaw(seat), c = Math.cos(a), s = Math.sin(a);
  const dx = x - CENTER.x, dz = z - CENTER.z;
  return [CENTER.x + dx * c + dz * s, CENTER.z - dx * s + dz * c];
}

/** Turn a table-space point by `yaw` about the table centre (in place). */
export function turnPoint(p: THREE.Vector3, yaw: number) {
  p.x -= CENTER.x; p.z -= CENTER.z;
  p.applyAxisAngle(Y, yaw);
  p.x += CENTER.x; p.z += CENTER.z;
  return p;
}

/** The rotation that takes seat 0's orientation to `seat`'s. */
export const seatQuat = (seat: number) => new THREE.Quaternion().setFromAxisAngle(Y, seatYaw(seat));

/** The table root's local transform that puts `seat` where seat 0 would be: turn by -yaw about CENTER. */
export function seatViewTransform(seat: number, root: THREE.Object3D) {
  const a = -seatYaw(seat);
  const c = new THREE.Vector3(CENTER.x, 0, CENTER.z);
  root.rotation.set(0, a, 0);
  root.position.copy(c).sub(c.clone().applyAxisAngle(Y, a));
}
