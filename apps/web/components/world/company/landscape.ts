import * as T from "three";
import { bake } from "../campus/scene";

type Plot = { x: number; z: number };
const waterLevel = -0.2;
const banks = [-1, 1];

// Keep the valley independent of the workspace and stable as plots populate.
// Across the town the channel stays between the two streets. Beyond them it
// broadens and bends into the foothills.
function channel(x: number) {
  const outer = T.MathUtils.smoothstep(Math.abs(x), 20, 38);
  const center = 0.16 * Math.sin(0.51 * x) + 0.075 * Math.cos(0.92 * x) + outer * 5 * Math.sin(0.21 * x);
  const radius = 1.24 + 0.085 * Math.sin(x * 0.77) + 0.07 * Math.cos(x * 1.62) + outer * 2;
  return { center, radius };
}

function height(x: number, z: number) {
  const shoulder = Math.max(Math.abs(z) - 13, Math.abs(x) - 21);
  const foothills = T.MathUtils.smoothstep(shoulder, 0, 8);
  const ridge = T.MathUtils.smoothstep(shoulder, 5, 22);
  const wave = Math.sin(x * 0.46 - z * 0.21) + Math.cos(z * 0.71 + x * 0.23);
  return T.MathUtils.smoothstep(Math.abs(z - channel(x).center), 4, 13) *
    (foothills * (1.65 + 0.64 * wave) + ridge * (2.95 + 1.1 * Math.cos(x * 0.27 + z * 0.52)));
}

function footpath(x: number, side: number) {
  return 11.92 + 0.35 * Math.cos(x * 0.42) + 0.25 * Math.sin(x * 0.86) * side;
}

// One continuous indexed surface from the high ground to the waterline. The
// shared channel cross section prevents gaps at oblique viewing angles.
function valley() {
  const position: number[] = [], color: number[] = [], indices: number[] = [];
  const lawn = new T.Color(0xb5cc8e), sage = new T.Color(0x89b37a), hill = new T.Color(0x508974);
  const path = new T.Color(0xe9d7af), shade = new T.Color(0xa79f78);
  const deep = new T.Color(0x328f9d), shallow = new T.Color(0x6ac2b6), foam = new T.Color(0xb2dfcf);
  const xs = Array.from({ length: 81 }, (_, i) => (i - 40) * 0.75);
  for (let i = 1; i <= 22; i++) {
    xs.unshift(-30 - i * 3);
    xs.push(30 + i * 3);
  }
  let stride = 0;
  for (const x of xs) {
    const { center, radius } = channel(x);
    const start = position.length / 3;
    const edge = (side: number) => {
      const z = center + radius * side;
      const points: [number, number, T.Color][] = [];
      const offset = (d: number, y: number, c: T.Color) => points.push([z + side * d, y, c]);
      offset(-0.57, waterLevel, deep);
      offset(-0.14, waterLevel, shallow);
      offset(0, waterLevel, foam);
      offset(0.045, waterLevel, foam);
      offset(0.12, -0.047, shade);
      offset(0.195, 0, path);
      const grass = (distance: number) => {
        const z = distance * side;
        const y = height(x, z);
        const tint = 0.46 + Math.sin(x * 0.63 + z) * 0.11 + Math.cos(x * 0.31 - z * 0.8) * 0.19;
        return [z, y, lawn.clone().lerp(sage, tint).lerp(hill, Math.min(y * 0.19, 0.83))] as const;
      };
      const land = (d: number) => points.push([...grass(d)]);
      land(z * side + 0.3);
      const trail = footpath(x, side);
      const blend = T.MathUtils.smoothstep(Math.abs(x), 19, 25);
      land(Math.max(4.6, z * side + 0.7));
      land(Math.max(8.3, z * side + 1.1));
      land(trail - 0.24);
      for (const d of [trail - 0.18, trail + 0.18]) {
        const [zz, y, base] = grass(d);
        points.push([zz, y, path.clone().lerp(base, blend)]);
      }
      land(trail + 0.24);
      for (let d = 13; d <= 29; d += 1.6) land(d);
      for (let d = 31; d < 96; d += 6) land(d);
      land(96);
      return points;
    };
    for (const [z, y, c] of [...edge(-1).reverse(), ...edge(1)]) {
      position.push(x, y, z);
      color.push(c.r, c.g, c.b);
    }
    stride = position.length / 3 - start;
    if (start) {
      for (let k = start; k < start + stride - 1; k++) {
        indices.push(k - stride, k - stride + 1, k, k, k - stride + 1, k + 1);
      }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(position, 3));
  geo.setAttribute("color", new T.Float32BufferAttribute(color, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const terrain = new T.Mesh(geo, new T.MeshLambertMaterial({ vertexColors: true }));
  terrain.receiveShadow = true;
  return terrain;
}

export function createLandscape(plots: readonly Plot[]): T.Group {
  const root = new T.Group(), props = new T.Group();
  const box = new T.BoxGeometry(), foliage = new T.IcosahedronGeometry(1);
  const cone = new T.ConeGeometry(1, 1, 7), upper = new T.ConeGeometry(1, 1, 7, 1, true);
  const palette = new Map<number, T.MeshLambertMaterial>();
  let sample = 5163;
  function random() {
    sample = Math.imul(16807, sample) >>> 0;
    return sample / 4294967296;
  }
  function shape(geo: T.BufferGeometry, c: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    if (!palette.has(c)) palette.set(c, new T.MeshLambertMaterial({ color: c }));
    const object = new T.Mesh(geo, palette.get(c));
    object.position.set(x, y, z);
    object.scale.set(w, h, d);
    props.add(object);
    return object;
  }

  // Moored skiff and timber landing. Leave both bridge spans clear.
  const pier = 5.7;
  for (let i = 0; i < 10; i++) {
    shape(box, i % 3 === 0 ? 0xae784a : 0xc28c54, pier, 0.022, 0.58 + i * 0.117, 0.72, 0.085, 0.11);
  }
  for (const x of [pier - 0.32, pier + 0.32]) {
    for (const z of [0.59, 1.48]) shape(box, 0x704c3c, x, -0.055, z, 0.084, 0.44, 0.084);
  }
  const hull = new T.CylinderGeometry(1, 0.82, 1, 8);
  shape(hull, 0x194b61, pier - 0.42, -0.153, 0.176, 0.84, 0.19, 0.293);
  shape(hull, 0xfff0cc, pier - 0.42, -0.025, 0.176, 0.85, 0.078, 0.299);
  shape(box, 0x397589, pier - 0.5, 0.1, 0.176, 0.59, 0.19, 0.392);
  shape(box, 0xffeacd, pier - 0.49, 0.213, 0.176, 0.66, 0.06, 0.44);
  shape(box, 0xe78245, pier - 0.12, 0.1, 0.176, 0.11, 0.19, 0.398);

  for (let i = 0; i < 170; i++) {
    const x = random() * 59 - 29.5;
    if (Math.abs(Math.abs(x) - 12) < 1.44 || (x > 4.22 && x < 6.38)) continue;
    const { center, radius } = channel(x);
    const z = center + (random() - 0.5) * 1.55 * radius;
    shape(box, i % 4 ? 0x65bcbb : 0xbbe2d6, x, waterLevel + 0.007, z, 0.102 + random() * 0.36, 0.009, 0.03);
    if (i % 3 === 0) {
      const stone = shape(foliage, i % 2 ? 0x8c9382 : 0xb3ad98, x, -0.12, center + (i % 2 ? 1 : -1) * radius, 0.186, 0.15, 0.119);
      stone.rotation.y = x;
    }
  }

  const pines = [0x296550, 0x397965, 0x448771];
  const canopy = [0x588e59, 0x669d5f, 0x8daf50, 0x70a470, 0xb1ba5c];
  function tree(x: number, z: number, size: number, pine: boolean) {
    const y = height(x, z);
    const shade = Math.floor(Math.abs(x * 173 + z * 47)) % canopy.length;
    shape(box, 0x805b41, x, y + 0.32 * size, z, size * 0.12, size * 1.48, size * 0.12);
    if (pine) {
      for (let i = 0; i < 3; i++) {
        const r = (0.64 - 0.127 * i) * size;
        shape(i ? upper : cone, pines[i], x, y + (1.02 + 0.465 * i) * size, z, r, 1.19 * size, r).rotation.y = size + i * 0.33;
      }
    } else {
      shape(foliage, canopy[shade], x, y + size * 1.24, z, size * 0.78, size * 0.92, size * 0.75).rotation.y = shade;
      shape(foliage, canopy[(shade + 1) % canopy.length], x + 0.18 * size, y + size * 1.77, z + size * 0.16,
        size * 0.54, size * 0.574, size * 0.56).rotation.y = size;
    }
  }

  // Broad stone steps connect the rear exits to the walking trail.
  for (const { x, z } of plots) {
    const side = Math.sign(z), start = Math.abs(z) + 2.86;
    const distance = footpath(x, side) - start;
    if (distance < 0.3 || Math.abs(x) > 19) continue;
    shape(box, 0xe2d5b9, x, 0.03, side * (start + 0.14), 1.02, 0.06, 0.28);
    shape(box, 0xe9d7af, x, 0.011, side * (start + (distance + 0.28) / 2), 0.64, 0.022, distance - 0.28);
  }

  // Preserve building envelopes, reserve the promenade and taper the trees
  // towards the foreground so their crowns never mask a nearby entrance.
  for (const side of banks) {
    for (let i = 0; i < 78; i++) {
      const x = (random() - 0.5) * 68;
      const distance = 13.4 + random() * 13;
      const pine = random() < 0.75;
      const count = 2 + Math.floor(random() * 3);
      for (let j = 0; j < count; j++) {
        const a = x + j * 1.1;
        const z = side * (distance + random() * 1.1);
        const size = 0.54 + random() * (side === 1 && distance < 17 ? 0.48 : 0.96);
        tree(a, z, size, pine);
      }
    }
    for (let i = 0; i < 120; i++) {
      const x = (random() - 0.5) * 50, z = side * (5.5 + random() * 5.4);
      const size = 0.5 + random() * 0.35;
      const pine = random() < 0.4;
      const r = size * 0.82;
      if (Math.abs(z) + r + 0.22 > footpath(x, side)) continue;
      const occupied = plots.some(plot => {
        const dx = Math.abs(plot.x - x);
        const path = side * plot.z > 0 && dx < 0.55 + r;
        const building = dx < 3.45 + r && Math.abs(plot.z - z) < 2.85 + r;
        return path || building;
      });
      if (!occupied) tree(x, z, size, pine);
    }
  }

  // Irregular stone outcrops continue the wooded hills beyond the town.
  for (const side of banks) {
    for (let i = 0; i < 13; i++) {
      const river = i < 6;
      const x = river ? (22 + random() * 10) * (i % 2 ? 1 : -1) : random() * 72 - 36;
      const z = side * (river ? 5.6 + random() * 4 : 25.4 + random() * 12);
      const size = river ? 0.8 : 1.66;
      for (let j = 0; j < (river ? 3 : 5); j++) {
        const a = x + (random() - 0.5) * size * 3;
        const b = z + (random() - 0.5) * size * 1.8;
        const r = size * (0.5 + random() * 0.72);
        shape(foliage, j % 2 ? 0x768f85 : 0x96a58b, a, height(a, b) - 0.1, b, r, r * 0.78, r * 0.8).rotation.y = a;
      }
      if (river) tree(x - 0.8, z, 0.82 + random() * 0.54, true);
    }
  }
  root.add(valley(), bake(props));
  return root;
}
