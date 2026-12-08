import * as THREE from 'three';
import { emptyFrame, type HandName, type InputBackend, type InputFrame } from './input';
import { tipOffset } from './tune';

// Flat-screen input: the mouse drives one synthetic hand at a time (as LibretroWebXR's
// DesktopControls does), so the same interaction code runs with no headset.
//   left button = trigger, right button (or shift+left) = grip,
//   Q = switch hands (the parked hand keeps its buttons), wheel = lift the hand.

export class FlatInput implements InputBackend {
  active: HandName = 'right';
  private out = emptyFrame();
  private ndc = new THREE.Vector2(0.3, -0.2);
  private ray = new THREE.Raycaster();
  private tips: Record<HandName, THREE.Vector3> = { left: new THREE.Vector3(), right: new THREE.Vector3() };
  private lift: Record<HandName, number> = { left: 0, right: 0 };
  private placed = false;
  onSwitch: (h: HandName) => void = () => {};

  constructor(private camera: THREE.PerspectiveCamera, dom: HTMLElement, private tableRoot: THREE.Object3D) {
    dom.addEventListener('contextmenu', e => e.preventDefault());
    dom.addEventListener('pointermove', e => {
      const r = dom.getBoundingClientRect();
      this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    });
    dom.addEventListener('pointerdown', e => {
      const h = this.out.hands[this.active];
      if (e.button === 2 || (e.button === 0 && e.shiftKey)) h.grip = true;
      else if (e.button === 0) h.trigger = true;
    });
    window.addEventListener('pointerup', e => {
      const h = this.out.hands[this.active];
      if (e.button === 2 || (e.button === 0 && h.grip && !h.trigger)) h.grip = false;
      else if (e.button === 0) h.trigger = false;
    });
    dom.addEventListener('wheel', e => {
      e.preventDefault();
      this.lift[this.active] = THREE.MathUtils.clamp(this.lift[this.active] - e.deltaY * 0.0002, 0, 0.4);
    }, { passive: false });
    window.addEventListener('keydown', e => {
      if (e.key === 'q' || e.key === 'Q') { this.active = this.active === 'right' ? 'left' : 'right'; this.onSwitch(this.active); }
    });
  }

  read(): InputFrame {
    const out = this.out;
    this.tableRoot.updateMatrixWorld();
    const tableY = new THREE.Vector3().setFromMatrixPosition(this.tableRoot.matrixWorld).y;
    if (!this.placed) {
      this.placed = true;
      this.tips.left.set(-0.28, 0, 0.12).applyMatrix4(this.tableRoot.matrixWorld);
      this.tips.right.set(0.28, 0, 0.12).applyMatrix4(this.tableRoot.matrixWorld);
    }
    const a = out.hands[this.active];
    // A grip-held decklet rides a little above the table so it doesn't clip through it.
    const lift = this.lift[this.active] + (a.grip ? 0.06 : 0);
    this.ray.setFromCamera(this.ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(tableY + lift));
    const hit = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (hit) this.tips[this.active].copy(hit);
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    const yaw = Math.atan2(-fwd.x, -fwd.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    for (const name of ['left', 'right'] as HandName[]) {
      const h = out.hands[name];
      h.tracked = true;
      h.gripQuat.copy(q);
      h.aimQuat.copy(q);
      h.tipPos = this.tips[name].clone();
      h.gripPos.copy(this.tips[name]).sub(tipOffset().applyQuaternion(q));
    }
    out.headPos.copy(this.camera.position);
    out.headQuat.copy(this.camera.quaternion);
    return out;
  }

  haptic() {}
}
