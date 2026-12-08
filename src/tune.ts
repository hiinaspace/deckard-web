import * as THREE from 'three';

// Feel constants. Starting guesses from the old Udon build, to re-tune in the headset.
// Override any of them from the URL: ?tune={"expandM":0.2}
export const TUNE = {
  /** Fingertip in grip space (WebXR grip: -Z forward, +Y up from the back of the hand). */
  tipOffset: [0, -0.015, -0.075] as [number, number, number],
  clickMs: 200,
  tapMoveM: 0.03,
  /** Two-hand spread: past spreadStartM of extra separation the deck starts fanning out (and
   *  snaps back if you let go); past spreadCommitM it stays spread. Measured from where the hands
   *  were when the second grip closed. */
  spreadStartM: 0.03,
  spreadCommitM: 0.12,
  /** A committed spread collapses back to a stack when the hands come this close. */
  collapseM: 0.14, // fingertips; two controllers can't get much closer than ~10 cm
  /** Pinch (Udon): tilt toward the viewer on lifting off, upright latch window, rotation filter per 90 Hz frame. */
  /** Release speed (m/s) above which held dice let go in the air are thrown. */
  throwSpeed: 0.6,
  liftTiltDeg: 40,
  /** Height above the surface over which a pinched card eases from flat to the full tilt. */
  liftTiltRangeM: 0.08,
  uprightEnterDeg: 20,
  uprightExitDeg: 30,
  pinchRotFilter: 0.3,
  tweenMs: 110,
  previewDelayMs: 250,
  previewMaxSpeed: 0.4,
  /** Preview sits this far ahead of the head (flattened forward) and this far above/below eye level. */
  previewDist: 0.75,
  previewDY: -0.04,
  /** Preview card height in meters (the "preview size" setting scales this). */
  previewHeight: 0.3,
  /** Mip LOD bias for card faces on the table (negative is sharper). */
  texBias: -1,
  /** How fast a set-down decklet eases onto its resting pose (1/s). */
  settleRate: 22,
  shakeSpeed: 0.55,
  shakeReversals: 3,
  shakeWindowMs: 900,
  touchM: 0.035,
  /** Reach around a deck the other hand grips: a grip here starts the two-hand session, so the
   *  second controller needn't crowd the first onto the card face. */
  sessionReachM: 0.08,
  hoverMarginM: 0.008,
  hoverAboveM: 0.04,
  filterMinCutoff: 1.5,
  filterBeta: 0.25,
  pinchGripM: 0.012, // card edge inset from the fingertip when pinch-held
};

try {
  const raw = new URLSearchParams(location.search).get('tune');
  if (raw) Object.assign(TUNE, JSON.parse(raw));
} catch (error) {
  console.warn('bad ?tune=', error);
}

export const tipOffset = () => new THREE.Vector3(...TUNE.tipOffset);
