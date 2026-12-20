import * as T from "three";
import { bake } from "../campus/scene";

export const riverRoad = 3.25;
export const bridgeX = 12;
export const deck = 0.045;

const cream = 0xfff7df, ivory = 0xf4edda, stone = 0xd4cfb9, curb = 0xb9bcae;
const ink = 0x203947, slate = 0x38566a, steel = 0x77939b, road = 0x66767b, brass = 0xf1af46;
const sides = [-1, 1];

function parts() {
  const group = new T.Group();
  const cube = new T.BoxGeometry();
  const post = new T.CylinderGeometry(1, 1, 1, 12);
  const paints = new Map<number, T.MeshLambertMaterial>();
  function add(geo: T.BufferGeometry, c: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    if (!paints.has(c)) paints.set(c, new T.MeshLambertMaterial({ color: c }));
    const mesh = new T.Mesh(geo, paints.get(c));
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    group.add(mesh);
    return mesh;
  }
  const box = (c: number, x: number, y: number, z: number, w: number, h: number, d: number) =>
    add(cube, c, x, y, z, w, h, d);
  const cylinder = (c: number, x: number, y: number, z: number, radius: number, h: number) =>
    add(post, c, x, y, z, radius, h, radius);
  return { group, box, cylinder };
}

// The towpaths follow the two quays. The bridges have open abutments so
// traffic can turn in either direction without going through a parapet.
export function streets() {
  const { group, box, cylinder } = parts();
  function lamp(x: number, z: number, side: number) {
    cylinder(ink, x, 0.18, z, 0.061, 0.22);
    cylinder(slate, x, 0.68, z, 0.027, 1.16);
    box(slate, x, 1.26, z - side * 0.105, 0.043, 0.045, 0.23);
    box(ink, x, 1.25, z - side * 0.335, 0.135, 0.063, 0.269);
    box(0xffdc8a, x, 1.21, z - side * 0.335, 0.118, 0.031, 0.21);
  }
  function kerb(a: number, b: number, z: number, side: number) {
    const x = (a + b) / 2, length = b - a;
    box(stone, x, 0.041, z + side * 1.035, length, 0.094, 0.306);
    box(ivory, x, 0.069, z + side * 0.908, length, 0.066, 0.057);
    box(cream, x, 0.048, z + side * 0.813, length, 0.008, 0.038);
    for (let j = 0; j < length; j += 0.67) {
      box(curb, a + j, 0.089, z + side * 1.069, 0.015, 0.004, 0.236);
    }
  }
  for (const side of sides) {
    const z = riverRoad * side;
    box(road, 0, 0.018, z, 35, 0.054, 1.8);
    kerb(-17.5, 17.5, z, side);
    kerb(-bridgeX + 1.14, bridgeX - 1.14, z, -side);
    for (const s of sides) {
      const stop = s * 17.5;
      kerb(Math.min(stop, s * (bridgeX + 1.14)), Math.max(stop, s * (bridgeX + 1.14)), z, -side);
      // Rounded ends, clipped to the end of the straightaway.
      function cap(color: number, radius: number, top: number) {
        const arc = new T.CylinderGeometry(radius, radius, 0.08, 14, 1, false, s > 0 ? 0 : Math.PI, Math.PI);
        const turn = new T.Mesh(arc, new T.MeshLambertMaterial({ color }));
        turn.position.set(stop, top - 0.04, z);
        group.add(turn);
      }
      cap(stone, 1.17, deck - 0.015);
      cap(road, 0.9, deck);
      // Clear, striped crossings before each intersection.
      const cross = (bridgeX - 1.64) * s;
      for (let i = -3; i <= 3; i++) box(ivory, cross, 0.051, z + i * 0.215, 0.678, 0.009, 0.119);
      for (const f of sides) box(brass, cross, 0.095, z + f * 1.016, 0.623, 0.014, 0.144);
      lamp(s * 10.79, z + 1.059 * side, side);
      lamp(s * 4.12, z - 1.05 * side, -side);
      lamp(s * 17.04, z + 1.06 * side, side);
    }
    for (let i = -20; i <= 20; i++) {
      const x = i * 0.835;
      if (Math.abs(Math.abs(x) - bridgeX) > 2.18) box(cream, x, 0.048, z, 0.424, 0.009, 0.051);
    }
  }
  for (const x of [-bridgeX, bridgeX]) {
    box(road, x, -0.014, 0, 1.8, 0.118, 4.7);
    box(steel, x, -0.09, 0, 2.08, 0.058, 4.62);
    for (let j = -2; j <= 2; j++) box(cream, x, 0.048, j * 0.835, 0.051, 0.009, 0.424);
    for (const f of sides) {
      box(0xa59988, x, -0.178, 1.47 * f, 2.05, 0.33, 0.205);
      box(ivory, x + f * 0.991, 0.018, 0, 0.217, 0.155, 4.22);
      box(cream, x + f * 0.817, 0.048, 0, 0.037, 0.008, 4.6);
      box(slate, x + f * 1.043, 0.213, 0, 0.042, 0.027, 3.86);
      box(slate, x + f * 1.043, 0.353, 0, 0.065, 0.056, 3.86);
      for (let i = -6; i <= 6; i++) {
        box(slate, x + f * 1.043, 0.214, i * 0.32, 0.046, 0.267, 0.046);
        if (i % 3 === 0) {
          box(steel, x + f * 1.043, 0.206, i * 0.32, 0.128, 0.37, 0.12);
          box(brass, x + f * 1.043, 0.409, i * 0.32, 0.133, 0.049, 0.138);
        }
      }
    }
  }
  return bake(group);
}

// All truck geometry is local to a single eastbound vehicle. Both the
// livery and the cab shape distinguish flatbed suppliers from box vans.
export function truck(inbound: boolean, index: number) {
  const { group, box, cylinder } = parts();
  const paint = inbound ? 0xf29526 : 0x028e85;
  const accent = inbound ? 0xffce64 : 0x46cead;
  // The contact patch travels with the chassis, outside the cached shadows.
  box(0x36424b, 0, 0.016, 0, 1.945, 0.021, 0.642);
  box(ink, 0, 0.248, 0, 2.036, 0.154, 0.696);
  box(paint, 0.68, 0.459, 0, 0.711, 0.384, 0.75);
  box(0x263f50, 0.65, 0.751, 0, 0.636, 0.262, 0.719);
  box(0x5c8ea1, 0.97, 0.774, 0, 0.023, 0.156, 0.574);
  box(paint, 0.65, 0.906, 0, 0.706, 0.106, 0.751);
  box(accent, 0.602, 0.967, 0, 0.431, 0.044, 0.563);
  box(ink, 1.036, 0.45, 0, 0.043, 0.181, 0.367);
  box(steel, 1.052, 0.274, 0, 0.054, 0.087, 0.719);
  for (const side of sides) {
    box(cream, 1.039, 0.49, side * 0.281, 0.025, 0.104, 0.135);
    box(0xff5634, -1.035, 0.303, side * 0.277, 0.043, 0.089, 0.118);
    box(paint, 0.469, 0.757, side * 0.354, 0.217, 0.229, 0.042);
    box(ink, 0.828, 0.72, side * 0.404, 0.087, 0.122, 0.088);
    for (const x of [-0.786, -0.433, 0.744]) {
      cylinder(0x192b36, x, 0.167, side * 0.325, 0.167, 0.146).rotation.x = Math.PI / 2;
      cylinder(steel, x, 0.167, side * 0.399, 0.09, 0.018).rotation.x = Math.PI / 2;
      cylinder(cream, x, 0.167, side * 0.411, 0.039, 0.012).rotation.x = Math.PI / 2;
    }
  }
  if (inbound) {
    box(steel, -0.351, 0.369, 0, 1.354, 0.085, 0.758);
    for (const i of [-1, 1]) {
      const x = -0.351 + i * 0.317;
      box(0xb2693b, x, 0.713, 0, 0.596, 0.606, 0.677);
      box(0xf2b768, x, 1.016, 0, 0.584, 0.048, 0.664);
      box(cream, x, 0.742, 0, 0.117, 0.63, 0.7);
    }
  } else {
    box(cream, -0.377, 0.713, 0, 1.304, 0.814, 0.758);
    box(paint, -0.377, 0.439, 0, 1.317, 0.143, 0.773);
    for (const i of [-1, 1]) {
      box(paint, -0.391, 0.793, i * 0.382, 0.464, 0.164, 0.02);
      box(accent, -0.377, 1.121, i * 0.287, 1.275, 0.027, 0.042);
      box(steel, -1.031, 0.809, i * 0.162, 0.025, 0.541, 0.034);
    }
  }
  const mesh = bake(group, index);
  mesh.castShadow = false;
  return mesh;
}
