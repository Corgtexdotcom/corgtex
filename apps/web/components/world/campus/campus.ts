import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { makeLandmark } from "./buildings";
import { bake, buildingType, model, seed, type Site } from "./scene";

const stone = 0xdde1da;
const brass = 0xc48e54;
const ink = 0x315060;
const pine = 0x427866;
const maple = 0x749c77;
const ash = 0x658e72;
const lime = 0x9db363;
const mint = 0xbcd09b;
const pavement = 0xede9d9;
const teak = 0xac7143;
const water = 0x5eabae;

function landscape() {
  const root = new T.Group();
  const cube = new T.BoxGeometry();
  const round = new T.DodecahedronGeometry();
  const pole = new T.CylinderGeometry(1, 1, 1, 8);
  const cone = new T.CylinderGeometry(0.06, 1, 1, 9);
  const mats = new Map<number, T.MeshLambertMaterial>();
  function add(g: T.BufferGeometry, c: number, x: number, y: number, z: number) {
    if (!mats.has(c)) mats.set(c, new T.MeshLambertMaterial({ color: c }));
    const m = new T.Mesh(g, mats.get(c));
    root.add(m);
    m.position.set(x, y, z);
    return m;
  }
  function box(c: number, x: number, y: number, z: number, w: number, h: number, d: number, r = 0) {
    const mesh = add(r ? new RoundedBoxGeometry(w, h, d, 1, r) : cube, c, x, y, z);
    if (!r) mesh.scale.set(w, h, d);
    return mesh;
  }
  function tree(x: number, z: number, s: number, index: number) {
    const shade = [pine, maple, ash, lime][index % 4];
    const shape = add(round, 0x95af82, x, 0.109, z);
    shape.scale.set(0.635 * s, 0.04, 0.597 * s);
    add(pole, 0x885b39, x, 0.65 * s, z).scale.set(0.085 * s, 1.18 * s, 0.085 * s);
    if (index % 3 === 0) {
      for (let i = 0; i < 3; i++) {
        const r = (0.603 - i * 0.11) * s;
        add(cone, i === 2 ? ash : pine, x, (1.1 + i * 0.446) * s, z).scale.set(r, 1.26 * s, r);
      }
    } else {
      const crown = add(round, shade, x, 1.429 * s, z);
      crown.scale.set(0.617 * s, 0.877 * s, 0.62 * s);
      crown.rotation.y = index * 0.91;
      const top = add(round, index % 2 ? maple : ash, x + 0.192 * s, 1.956 * s, z + 0.027 * s);
      top.scale.set(0.433 * s, 0.516 * s, 0.407 * s);
    }
  }
  function bench(x: number, z: number, yaw = 0) {
    const plank = (a: number, h: number, b: number, w: number, d: number, l: number, c: number) => {
      const X = x + Math.cos(yaw) * a + Math.sin(yaw) * b;
      const Z = z + Math.cos(yaw) * b - Math.sin(yaw) * a;
      box(c, X, h, Z, w, d, l).rotation.y = yaw;
    };
    for (const side of [-1, 1]) {
      plank(0.482 * side, 0.158, 0, 0.095, 0.219, 0.36, ink);
      plank(0.482 * side, 0.37, -0.173, 0.064, 0.423, 0.064, ink);
    }
    for (let i = 0; i < 3; i++) plank(0, 0.278, (i - 1) * 0.123, 1.348, 0.071, 0.109, teak);
    for (let i = 0; i < 2; i++) plank(0, 0.419 + i * 0.117, -0.171, 1.347, 0.091, 0.055, brass);
  }
  function light(x: number, z: number) {
    box(ink, x, 0.556, z, 0.048, 1.042, 0.048);
    box(0xffefb2, x, 1.184, z, 0.14, 0.21, 0.14);
    box(ink, x, 1.316, z, 0.205, 0.056, 0.205);
    box(ink, x, 1.062, z, 0.18, 0.053, 0.18);
  }
  function bed(x: number, z: number, w: number, d: number) {
    box(0xece3cb, x, 0.16, z, w, 0.192, d, 0.067);
    box(ash, x, 0.303, z, w - 0.136, 0.19, d - 0.136, 0.064);
    const steps = Math.floor(Math.max(w, d) * 5);
    for (let i = 0; i < steps; i++) {
      const n = (i + 0.6) / steps - 0.5;
      const blade = add(round, [0xf6c060, 0xf1edd0, 0xeb8765, lime][i % 4], x + n * (w - 0.29), 0.415, z + n * (d - 0.29));
      blade.scale.set(0.066, 0.087, 0.068);
    }
  }
  return { root, box, tree, bench, light, bed };
}
type Landscape = ReturnType<typeof landscape>;

// One plaza per row. Ground-level crossings are for orientation only and do
// not imply business relationships between the teams on either side.
function boulevard(t: Landscape, width: number, z: number) {
  const { box, light } = t;
  const count = Math.floor(width / 1.45);
  const step = (width - 0.484) / count;
  for (let i = 0; i < count; i++) {
    const x = (i - (count - 1) / 2) * step;
    box(i % 3 === 1 ? 0xe7e6d9 : pavement, x, 0.025, z, step - 0.014, 0.078, 1.016);
  }
  for (let i = 0; i < Math.floor(width / 6); i++) {
    const x = 3.28 + i * 6.6 - width / 2;
    light(x, z + 0.484);
  }
}

function canal(t: Landscape, width: number, columns: number) {
  const { box } = t;
  box(water, 0, 0.036, 0, width - 0.206, 0.074, 3.514);
  for (let direction = -1; direction <= 1; direction += 2) {
    box(stone, 0, 0.094, 1.77 * direction, width - 0.236, 0.116, 0.155);
    box(0xa2c6c0, 0, 0.086, 1.656 * direction, width - 0.242, 0.025, 0.048);
  }
  for (let i = 0; i < Math.floor(width * 2); i++) {
    const x = -width / 2 + 0.47 + i * 0.48;
    const z = Math.sin(i * 7.4) * 1.439;
    box(0x93ccca, x, 0.078, z, 0.123 + 0.056 * (i % 4), 0.012, 0.023);
  }
  const crossings = columns > 2 ? [-1, 1] : [0];
  for (const side of crossings) {
    const x = (side * width) / 5.85;
    for (let i = -12; i <= 12; i++) {
      box(i % 2 ? 0xbd8852 : brass, x, 0.172 - Math.abs(i) * 0.004, i * 0.169, 1.18, 0.098, 0.156);
    }
    for (const direction of [-1, 1]) {
      for (let i = -2; i <= 2; i++) box(ink, x + 0.578 * direction, 0.29, i * 0.946, 0.057, 0.347, 0.064);
      box(ink, x + 0.578 * direction, 0.472, 0, 0.067, 0.068, 3.904);
    }
  }
}

function plot(t: Landscape, x: number, z: number, s: Site, index: number) {
  const { box, tree, bench, bed } = t;
  const tone = s.active ? 0x168879 : stone;
  const kind = buildingType(s);
  const angle = (index % 2 === 0 ? 1 : -1) * 0.124;
  box(mint, x, 0.028, z, 6.4, 0.115, 4.845, 0.069);
  box(tone, x, 0.08, z, 5.44, 0.145, 4.47, 0.066).rotation.y = angle;
  box(0xf1ecd8, x, 0.168, z, 5.29, 0.063, 4.31).rotation.y = angle;
  for (let i = 0; i < 3; i++) box(pavement, x, 0.153 - i * 0.033, z + 2.2 + 0.155 * i, 1.49 + 0.18 * i, 0.09, 0.18);
  box(0xe3e3d8, x, 0.04, z + 2.67, 1.87, 0.07, 0.672);
  const building = makeLandmark(kind);
  building.position.set(x, 0.197, z);
  building.rotation.y = angle;
  const mesh = bake(building, index);
  for (const side of [-1, 1]) {
    tree(x + side * 2.914, z - 1.624, 0.733 + (seed(s.id + side) % 18) / 100, index + side + 3);
    tree(x + side * 2.965, z + 0.271, 0.556 + (seed(s.id + side) % 17) / 100, index + side + 1);
    if (side === 1) {
      bed(x + side * 2.186, z + 2.165, 1.569, 0.426);
    } else {
      bench(x + side * 2.163, z + 2.162);
    }
  }
  return mesh;
}

export function createCampus(sites: readonly Site[]) {
  const group = new T.Group();
  const t = landscape();
  const anchors: T.Vector3[] = [];
  const twoRows = sites.length > 2;
  const cols = twoRows ? Math.ceil(sites.length / 2) : Math.max(1, sites.length);
  const width = cols * 6.8 + 1.24,
    depth = twoRows ? 18.37 : 8.79;
  // The front and rear promenades remain at the same elevation when a
  // neighboring building opens. World-space anchor order matches the input.
  t.box(0x819995, 0, -0.482, 0, width - 0.294, 0.522, depth - 0.288, 0.195);
  t.box(0xe8e9df, 0, -0.226, 0, width, 0.418, depth, 0.154);
  t.box(0xc6d6b0, 0, -0.061, 0, width - 0.254, 0.139, depth - 0.264, 0.056);
  if (twoRows) {
    canal(t, width, cols);
    boulevard(t, width, -2.431);
    boulevard(t, width, 2.431);
  }
  boulevard(t, width, twoRows ? 8.016 : 3.143);
  const rowZ = twoRows ? [-5.556, 4.933] : [0];
  rowZ.forEach((z, row) => {
    const start = row * cols;
    const length = Math.min(cols, sites.length - start);
    for (let i = 0; i < length; i++) {
      const index = start + i,
        site = sites[index],
        x = (i - (length - 1) / 2) * 6.8;
      group.add(plot(t, x, z, site, index));
      anchors.push(new T.Vector3(x, twoRows && !row ? 0.45 : 0.182, z + 2.707));
      for (const side of [-1, 1]) {
        t.box(stone, x + 2.07 * side, 0.064, z - 2.467, 1.773, 0.086, 0.389);
      }
    }
    if (length < cols) {
      for (const side of [-1, 1]) {
        const x = side * (width / 2 - 1.796);
        t.box(pavement, x, 0.026, z, 2.728, 0.083, 4.673, 0.071);
        t.bed(x - 1.035 * side, z, 0.467, 4.278);
        t.bench(x, z, (-side * Math.PI) / 2);
        for (const step of [-1, 1]) t.tree(x + 0.204 * side, z + step * 1.544, 0.866, step + 4);
      }
    }
  });
  const back = twoRows ? -8.61 : -3.455;
  for (let i = 0; i < cols * 3; i++) {
    const x = (i - (cols * 3 - 1) / 2) * 2.152;
    if (i % 2 === 0) t.bed(x, back, 1.888, 0.51);
    else t.tree(x, back + 0.174, 0.738, i);
  }
  if (!sites.length) t.bench(0, 0);
  group.add(bake(t.root));
  // Static campus views can be rendered on demand.
  return model(group, anchors, () => {});
}
