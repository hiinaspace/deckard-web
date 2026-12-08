import * as THREE from 'three';

// Seam 1: every input backend fills the same per-frame struct, in world space.
// The interaction core never knows whether it came from WebXR, the mouse or a test script.

export type HandName = 'left' | 'right';
export const HANDS: HandName[] = ['left', 'right'];

export interface HandFrame {
  tracked: boolean;
  gripPos: THREE.Vector3;
  gripQuat: THREE.Quaternion;
  /** Pointing frame (WebXR target ray: -Z forward, +Y up). Grip space differs per controller:
   *  OpenXR runs grip -Z along the fist, which is up the handle on Index-style controllers. */
  aimQuat: THREE.Quaternion;
  trigger: boolean;
  grip: boolean;
  /** Menu button (X/Y on the left controller, A/B on the right). */
  menu: boolean;
  /** Set when the backend knows the fingertip directly (hand tracking, mouse). */
  tipPos?: THREE.Vector3;
}

export interface InputFrame {
  headPos: THREE.Vector3;
  headQuat: THREE.Quaternion;
  hands: Record<HandName, HandFrame>;
}

export interface InputBackend {
  read(frame?: XRFrame): InputFrame;
  haptic(hand: HandName, amp: number, ms: number): void;
}

export function emptyFrame(): InputFrame {
  const hand = (): HandFrame => ({ tracked: false, gripPos: new THREE.Vector3(), gripQuat: new THREE.Quaternion(), aimQuat: new THREE.Quaternion(), trigger: false, grip: false, menu: false });
  return { headPos: new THREE.Vector3(0, 1.5, 0.4), headQuat: new THREE.Quaternion(), hands: { left: hand(), right: hand() } };
}

/** Analog button with hysteresis, so a resting finger on Index grips doesn't chatter. */
function hyst(prev: boolean, value: number) {
  return prev ? value > 0.35 : value > 0.6;
}

/** Analog value, or 1 for a digital press that reports no value. */
function buttonValue(b: GamepadButton | undefined) {
  if (!b) return 0;
  return Math.max(b.value, b.pressed ? 1 : 0);
}

function isTrackedHand(src: XRInputSource) {
  if (src.profiles.some(p => p.includes('hand'))) return true;
  return !src.gamepad || src.gamepad.buttons.length < 2;
}

export interface XRSourceProbe {
  /** Grip and aim orientation as yaw/pitch/roll in degrees (YXZ), for checking axis conventions. */
  gripYPR?: number[]; aimYPR?: number[];
  handedness: string; profiles: string[]; mapping?: string; hasHand: boolean; path: 'hand' | 'controller';
  buttons: { v: number; p: boolean; t: boolean }[]; axes: number[];
}

export class XRInput implements InputBackend {
  private session: XRSession | null = null;
  /** What each input source reports right now (for remote debugging over CDP). */
  probe(): XRSourceProbe[] {
    const r3 = (x: number) => Math.round(x * 1000) / 1000;
    const ypr = (q: THREE.Quaternion) => { const e = new THREE.Euler().setFromQuaternion(q, 'YXZ'); return [e.y, e.x, e.z].map(v => Math.round(THREE.MathUtils.radToDeg(v))); };
    return [...(this.session?.inputSources ?? [])].map(src => ({
      gripYPR: src.handedness === 'left' || src.handedness === 'right' ? ypr(this.frameOut.hands[src.handedness].gripQuat) : undefined,
      aimYPR: src.handedness === 'left' || src.handedness === 'right' ? ypr(this.frameOut.hands[src.handedness].aimQuat) : undefined,
      handedness: src.handedness, profiles: [...src.profiles], mapping: src.gamepad?.mapping, hasHand: !!src.hand,
      path: src.hand && isTrackedHand(src) ? 'hand' : 'controller',
      buttons: [...(src.gamepad?.buttons ?? [])].map(b => ({ v: r3(b.value), p: b.pressed, t: b.touched })),
      axes: [...(src.gamepad?.axes ?? [])].map(r3),
    }));
  }

  private frameOut = emptyFrame();
  private sources: Partial<Record<HandName, XRInputSource>> = {};
  constructor(private renderer: THREE.WebGLRenderer) {}

  read(frame?: XRFrame): InputFrame {
    const out = this.frameOut;
    const ref = this.renderer.xr.getReferenceSpace();
    for (const h of Object.values(out.hands)) h.tracked = false;
    if (!frame || !ref) return out;
    this.session = frame.session;
    const viewer = frame.getViewerPose(ref);
    if (viewer) {
      const t = viewer.transform;
      out.headPos.set(t.position.x, t.position.y, t.position.z);
      out.headQuat.set(t.orientation.x, t.orientation.y, t.orientation.z, t.orientation.w);
    }
    this.sources = {};
    for (const src of frame.session.inputSources) {
      if (src.handedness !== 'left' && src.handedness !== 'right') continue;
      const h = out.hands[src.handedness];
      this.sources[src.handedness] = src;
      const aim = frame.getPose(src.targetRaySpace, ref);
      if (aim) { const o = aim.transform.orientation; h.aimQuat.set(o.x, o.y, o.z, o.w); }
      // Some runtimes (SteamVR via Chromium) attach a hand skeleton to controllers too. Only a
      // real tracked hand, with no controller buttons, takes the pinch/curl path.
      if (src.hand && isTrackedHand(src)) {
        this.readHand(frame, ref, src.hand, h);
        continue;
      }
      const pose = frame.getPose(src.gripSpace ?? src.targetRaySpace, ref);
      if (!pose) continue;
      h.tracked = true;
      h.tipPos = undefined;
      const t = pose.transform;
      h.gripPos.set(t.position.x, t.position.y, t.position.z);
      h.gripQuat.set(t.orientation.x, t.orientation.y, t.orientation.z, t.orientation.w);
      const b = src.gamepad?.buttons;
      h.trigger = hyst(h.trigger, buttonValue(b?.[0]));
      h.grip = hyst(h.grip, buttonValue(b?.[1]));
      h.menu = !!(b?.[4]?.pressed || b?.[5]?.pressed);
    }
    return out;
  }

  // Hand tracking: wrist as grip, index tip as fingertip, thumb–index pinch as trigger,
  // middle and ring curled to the palm as grip. Untuned; controllers are the v1 target.
  private readHand(frame: XRFrame, ref: XRReferenceSpace, hand: XRHand, h: HandFrame) {
    const pose = (j: XRHandJoint) => {
      const space = hand.get(j);
      return space ? frame.getJointPose?.(space, ref) : undefined;
    };
    const wrist = pose('wrist');
    const index = pose('index-finger-tip');
    const thumb = pose('thumb-tip');
    const middle = pose('middle-finger-tip');
    const palm = pose('middle-finger-metacarpal');
    if (!wrist || !index || !thumb) return;
    h.tracked = true;
    const p = (j: XRJointPose) => new THREE.Vector3(j.transform.position.x, j.transform.position.y, j.transform.position.z);
    h.gripPos.copy(p(wrist));
    const o = wrist.transform.orientation;
    h.gripQuat.set(o.x, o.y, o.z, o.w);
    h.tipPos = p(index);
    const pinch = p(thumb).distanceTo(h.tipPos);
    h.trigger = h.trigger ? pinch < 0.03 : pinch < 0.015;
    if (middle && palm) {
      const curl = p(middle).distanceTo(p(palm));
      h.grip = h.grip ? curl < 0.07 : curl < 0.05;
    }
  }

  haptic(hand: HandName, amp: number, ms: number) {
    const gp = this.sources[hand]?.gamepad as (Gamepad & { hapticActuators?: { pulse(a: number, d: number): Promise<boolean> }[] }) | undefined;
    if (!gp) return;
    try {
      if (gp.hapticActuators?.[0]) void gp.hapticActuators[0].pulse(amp, ms);
      else void gp.vibrationActuator?.playEffect('dual-rumble', { duration: ms, strongMagnitude: amp, weakMagnitude: amp });
    } catch (error) {
      console.warn('haptics', error);
    }
  }
}

/** Test backend: scripts set tips in table space; see main.ts `__deckard`. */
export class ScriptInput implements InputBackend {
  frame = emptyFrame();
  haptics: { hand: HandName; amp: number; ms: number }[] = [];
  read() { return this.frame; }
  haptic(hand: HandName, amp: number, ms: number) { this.haptics.push({ hand, amp, ms }); }
}
