import * as THREE from 'three';

// Card sounds, synthesized with WebAudio (no sample files): filtered noise for paper, short sine
// thumps for refusals. Each sound plays from the decklet it belongs to, through an HRTF panner
// whose listener follows the head.

export type SoundKind = 'draw' | 'place' | 'merge' | 'tap' | 'flip' | 'shuffle' | 'spread' | 'collapse' | 'refuse' | 'click' | 'dice';

export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  enabled = true;
  /** Plays made (also counted when muted or before audio starts), for tests. */
  readonly played: SoundKind[] = [];

  /** Create or resume the context; call from a user gesture (a click, entering VR). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.6;
      this.master.connect(this.ctx.destination);
      const n = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, n, n);
      const ch = this.noise.getChannelData(0);
      for (let i = 0; i < n; i++) ch[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setListener(pos: THREE.Vector3, quat: THREE.Quaternion) {
    const l = this.ctx?.listener;
    if (!l || !l.positionX) return;
    const t = this.ctx!.currentTime;
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
    const u = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    l.positionX.setValueAtTime(pos.x, t); l.positionY.setValueAtTime(pos.y, t); l.positionZ.setValueAtTime(pos.z, t);
    l.forwardX.setValueAtTime(f.x, t); l.forwardY.setValueAtTime(f.y, t); l.forwardZ.setValueAtTime(f.z, t);
    l.upX.setValueAtTime(u.x, t); l.upY.setValueAtTime(u.y, t); l.upZ.setValueAtTime(u.z, t);
  }

  play(kind: SoundKind, at?: THREE.Vector3, gain = 1) {
    this.played.push(kind);
    if (this.played.length > 100) this.played.shift();
    const ctx = this.ctx;
    if (!this.enabled || !ctx || ctx.state !== 'running') return;
    let out: AudioNode = this.master!;
    if (at) {
      const p = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 0.5, rolloffFactor: 1, positionX: at.x, positionY: at.y, positionZ: at.z });
      p.connect(out);
      out = p;
    }
    const t = ctx.currentTime + 0.005;
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    switch (kind) {
      case 'draw': this.swish(out, t, 0.09, rnd(1800, 2200), 3800, 0.5 * gain); break;
      case 'place': this.swish(out, t, 0.05, 900, 700, 0.55 * gain); this.thump(out, t, 140, 0.04, 0.25 * gain); break;
      case 'merge': this.swish(out, t, 0.07, 1300, 900, 0.45 * gain); this.thump(out, t + 0.02, 170, 0.035, 0.2 * gain); break;
      case 'tap': this.swish(out, t, 0.11, 1600, 1100, 0.35 * gain); break;
      case 'flip': this.swish(out, t, 0.045, 3000, 4500, 0.4 * gain); this.swish(out, t + 0.05, 0.03, 1200, 900, 0.3 * gain); break;
      case 'shuffle':
        // A riffle: a run of small paper ticks that speeds up, then a settle.
        for (let i = 0, dt = 0; i < 26; i++) { dt += 0.03 * (1 - i / 40); this.swish(out, t + dt, 0.018, rnd(2200, 3600), 2500, 0.22 * gain); }
        this.swish(out, t + 0.72, 0.08, 900, 700, 0.45 * gain);
        break;
      case 'spread': for (let i = 0; i < 7; i++) this.swish(out, t + i * 0.03, 0.03, 2400 + i * 180, 2600 + i * 180, 0.22 * gain); break;
      case 'collapse': for (let i = 0; i < 5; i++) this.swish(out, t + i * 0.02, 0.025, 3000 - i * 300, 2400 - i * 250, 0.22 * gain); this.thump(out, t + 0.11, 160, 0.04, 0.2 * gain); break;
      case 'refuse': this.thump(out, t, 180, 0.07, 0.35 * gain); this.thump(out, t + 0.11, 150, 0.08, 0.35 * gain); break;
      case 'click': this.tone(out, t, 1250, 0.025, 0.12 * gain); break;
      case 'dice': {
        // Dice landing (the flight takes 0.4 s): a few hard clicks and knocks, closer together
        // and quieter as they settle.
        let at = t + 0.38;
        for (let i = 0; i < 9; i++) {
          const k = 1 - i / 9;
          this.tone(out, at, rnd(2400, 4200), 0.012, 0.22 * k * gain);
          this.thump(out, at, rnd(220, 340), 0.03, 0.18 * k * gain);
          at += 0.025 + 0.07 * k * Math.random();
        }
        break;
      }
    }
  }

  /** Band-passed noise sweeping from f0 to f1: paper sliding on paper. */
  private swish(out: AudioNode, t: number, dur: number, f0: number, f1: number, gain: number) {
    const ctx = this.ctx!;
    const src = new AudioBufferSourceNode(ctx, { buffer: this.noise! });
    const bp = new BiquadFilterNode(ctx, { type: 'bandpass', Q: 1.1, frequency: f0 });
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = new GainNode(ctx, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + Math.min(0.008, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(bp).connect(g).connect(out);
    src.start(t, Math.random() * 0.8, dur + 0.02);
  }

  /** A soft low knock: the table taking a card's weight. */
  private thump(out: AudioNode, t: number, f: number, dur: number, gain: number) {
    const ctx = this.ctx!;
    const o = new OscillatorNode(ctx, { type: 'sine', frequency: f });
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 0.6, t + dur);
    const g = new GainNode(ctx, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + dur + 0.02);
  }

  private tone(out: AudioNode, t: number, f: number, dur: number, gain: number) {
    const ctx = this.ctx!;
    const o = new OscillatorNode(ctx, { type: 'sine', frequency: f });
    const g = new GainNode(ctx, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + dur + 0.02);
  }
}
