import * as THREE from 'three';

// One-Euro filter (Casiez et al. 2012) on a 3-vector.
function alpha(cutoff: number, dt: number) {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

export class OneEuro3 {
  private x: THREE.Vector3 | null = null;
  private dx = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  constructor(public minCutoff: number, public beta: number, public dCutoff = 1) {}

  reset() { this.x = null; this.dx.set(0, 0, 0); }

  filter(v: THREE.Vector3, dt: number, out: THREE.Vector3): THREE.Vector3 {
    if (!this.x || dt <= 0) { this.x = v.clone(); return out.copy(v); }
    this.tmp.copy(v).sub(this.x).divideScalar(dt);
    this.dx.lerp(this.tmp, alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * this.dx.length();
    this.x.lerp(v, alpha(cutoff, dt));
    return out.copy(this.x);
  }
}
