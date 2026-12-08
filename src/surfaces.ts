/// <reference types="vite/client" />
import * as THREE from 'three';

// Table, playmat and floor surfaces: CC0 Poly Haven textures in public/textures (see LICENSE.md
// there). Each set is a colour map, an OpenGL normal map and an ARM map (AO, roughness, metal).

const loader = new THREE.TextureLoader();
const base = `${import.meta.env.BASE_URL}textures/`;

function load(file: string, repeat: [number, number], aniso: number, srgb: boolean) {
  const t = loader.load(base + file);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(...repeat);
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function maps(name: string, repeat: [number, number], aniso: number) {
  return {
    map: load(`${name}_diff.jpg`, repeat, aniso, true),
    normalMap: load(`${name}_nor.jpg`, repeat, aniso, false),
    roughnessMap: load(`${name}_arm.jpg`, repeat, aniso, false),
  };
}

/** Green velvet playmat of w×d metres (the scan tile is about 28 cm across). */
export function velvetMaterial(w: number, d: number, aniso: number) {
  const m = maps('velvet', [w / 0.28, d / 0.28], aniso);
  return new THREE.MeshPhysicalMaterial({
    ...m, color: 0x2d6b4c, roughness: 1, normalScale: new THREE.Vector2(0.6, 0.6),
    // Velvet's look is its sheen: a soft bright rim at grazing angles.
    sheen: 1, sheenColor: new THREE.Color(0x5fae84), sheenRoughness: 0.45,
  });
}

/** Wood table top of w×d metres (the scan is 1.5 m across). */
export function woodMaterial(w: number, d: number, aniso: number) {
  return new THREE.MeshStandardMaterial({ ...maps('wood', [w / 1.5, d / 1.5], aniso), roughness: 1, color: 0xa89480 });
}

/** Plank floor of size×size metres (the scan is about 2 m across). */
export function floorMaterial(size: number, aniso: number) {
  return new THREE.MeshStandardMaterial({ ...maps('floor', [size / 2, size / 2], aniso), roughness: 1, color: 0x4e463f });
}
