import * as THREE from 'three';
import type { HandName } from './input';

// The hover preview as WebXR quad layers: the compositor samples the card image straight onto
// the display (one resample, in lens space) instead of it being drawn into the eye buffer and
// resampled again. That is how VR browsers keep text crisp. One static layer per shown preview,
// recreated when the card (or its image) changes; quads sit on top of the 3D scene.

export interface LayerItem {
  hand: HandName;
  /** Changes whenever the content must be redrawn (card, face, image loaded). */
  key: string;
  draw: () => HTMLCanvasElement;
  /** Size in metres and pose in world (XR reference) space, +Z facing the viewer. */
  w: number; h: number;
  pos: THREE.Vector3; quat: THREE.Quaternion;
}

interface Live { layer: XRQuadLayer; key: string; canvas: HTMLCanvasElement | null }

export class QuadPreview {
  enabled = true;
  private live = new Map<HandName, Live>();
  private order = '';
  private failed = false;
  onEvent: (msg: string) => void = () => {};

  constructor(private renderer: THREE.WebGLRenderer) {}

  static available() {
    return typeof XRWebGLBinding !== 'undefined' && 'createQuadLayer' in XRWebGLBinding.prototype;
  }

  /** Whether layers are being shown this frame (the mesh preview hides its faces then). */
  get active() { return this.enabled && !this.failed && this.renderer.xr.isPresenting && QuadPreview.available(); }

  update(frame: XRFrame | undefined, items: LayerItem[]) {
    const xr = this.renderer.xr;
    const session = xr.getSession();
    if (!this.active || !frame || !session) { if (this.live.size) this.clear(session); return; }
    try {
      const binding = xr.getBinding() as XRWebGLBinding;
      const space = xr.getReferenceSpace()!;
      const gl = this.renderer.getContext() as WebGL2RenderingContext;
      for (const n of [...this.live.keys()]) if (!items.some(i => i.hand === n)) this.drop(n);
      for (const it of items) {
        let l = this.live.get(it.hand);
        if (l && l.key !== it.key) { this.drop(it.hand); l = undefined; }
        if (!l) {
          const canvas = it.draw();
          const init = { space, viewPixelWidth: canvas.width, viewPixelHeight: canvas.height, width: it.w, height: it.h, isStatic: true, layout: 'mono' as XRLayerLayout };
          let layer: XRQuadLayer;
          try { layer = binding.createQuadLayer({ ...init, colorFormat: gl.SRGB8_ALPHA8 }); }
          catch { layer = binding.createQuadLayer(init); }
          l = { layer, key: it.key, canvas };
          this.live.set(it.hand, l);
        }
        l.layer.width = it.w;
        l.layer.height = it.h;
        l.layer.transform = new XRRigidTransform(
          { x: it.pos.x, y: it.pos.y, z: it.pos.z },
          { x: it.quat.x, y: it.quat.y, z: it.quat.z, w: it.quat.w });
        if (l.layer.needsRedraw && l.canvas) {
          const sub = binding.getSubImage(l.layer, frame);
          gl.bindTexture(gl.TEXTURE_2D, sub.colorTexture);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, l.canvas);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.bindTexture(gl.TEXTURE_2D, null);
          this.renderer.resetState();
        }
      }
      this.syncOrder(session);
    } catch (e) {
      // Anything the runtime refuses: fall back to the mesh preview for the rest of the session.
      this.failed = true;
      this.onEvent(`quad layer failed, using mesh preview: ${(e as Error).message}`);
      this.clear(session);
    }
  }

  /** Session ended: forget layers and allow a retry next session. */
  reset() { this.live.clear(); this.order = ''; this.failed = false; }

  private drop(n: HandName) {
    this.live.get(n)?.layer.destroy();
    this.live.delete(n);
  }

  private clear(session: XRSession | null) {
    for (const n of [...this.live.keys()]) this.drop(n);
    if (session) this.syncOrder(session);
  }

  /** Keep the session's layer list as [three's projection layer, ...our quads]. */
  private syncOrder(session: XRSession) {
    const quads = [...this.live.values()].map(l => l.layer);
    const key = [...this.live.entries()].map(([n, l]) => `${n}:${l.key}`).join(',');
    if (key === this.order) return;
    const own = new Set<XRLayer>(quads);
    const base = (session.renderState.layers ?? []).filter(l => !(l instanceof XRQuadLayer) || own.has(l)).filter(l => !own.has(l));
    session.updateRenderState({ layers: [...base, ...quads] });
    this.order = key;
  }
}
