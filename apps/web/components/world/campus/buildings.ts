import * as THREE from "three";
import type { Building } from "./scene";
type Vec = [number, number, number];
type Tools = ReturnType<typeof tools>;

// Coordinates are in campus units. All entrances face +Z and the steps end at ground level.
const PI = Math.PI,
  Y = new THREE.Vector3(0, 1, 0);
const ivory = 0xfff2d8,
  porcelain = 0xfff9eb,
  stone = 0xd9ceb5,
  shade = 0x9e947e;
const glass = 0x214453,
  blueglass = 0x3c687c,
  lightglass = 0x6295a7,
  gold = 0xf5b254;
const oak = 0xc47a46,
  walnut = 0x75472e,
  steel = 0x35505d,
  slate = 0x475c66;
const v = (xyz: number[]) => new THREE.Vector3(...xyz);
const both = [-1, 1];

function tools(id: Building) {
  const root = new THREE.Group(),
    materials = new Map<number, THREE.MeshLambertMaterial>();
  root.name = "landmark-" + id;
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  function mesh(geo: THREE.BufferGeometry, x: number, y: number, z: number, color: number) {
    if (!materials.has(color)) materials.set(color, new THREE.MeshLambertMaterial({ color }));
    const m = new THREE.Mesh(geo, materials.get(color));
    m.castShadow = true;
    m.receiveShadow = true;
    m.position.set(x, y, z);
    root.add(m);
    return m;
  }
  function box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, ry = 0) {
    const m = mesh(boxGeo, x, y, z, color);
    m.scale.set(w, h, d);
    m.rotation.y = ry;
    return m;
  }
  function cylinder(x: number, y: number, z: number, r: number, h: number, c: number, n = 20, rTop = r) {
    return mesh(new THREE.CylinderGeometry(rTop, r, h, n), x, y, z, c);
  }
  function span(a: number[], b: number[], make: (x: number, y: number, z: number, h: number) => THREE.Mesh) {
    const p = v(a),
      q = v(b),
      axis = q.clone().sub(p);
    const m = make(...p.lerp(q, 0.5).toArray(), axis.length());
    m.quaternion.setFromUnitVectors(Y, axis.normalize());
    return m;
  }
  const rod = (a: number[], b: number[], r: number, c: number, n = 10) =>
    span(a, b, (x, y, z, h) => cylinder(x, y, z, r, h, c, n));
  const beam = (a: number[], b: number[], w: number, d: number, c: number) =>
    span(a, b, (x, y, z, h) => box(x, y, z, w, h, d, c));
  // Construct convex, flat-shaded solids. Faces are wound away from their center.
  function solid(vertices: number[][], faces: number[][], c: number) {
    const pts = vertices.map(v),
      center = new THREE.Vector3();
    pts.forEach((point) => center.add(point));
    center.divideScalar(pts.length);
    const position: number[] = [];
    for (const f of faces) {
      for (let i = 1; i < f.length - 1; i++) {
        const a = pts[f[0]],
          b = pts[f[i]],
          d = pts[f[i + 1]];
        const normal = b.clone().sub(a).cross(d.clone().sub(a));
        if (normal.dot(a.clone().sub(center)) < 0) position.push(...a.toArray(), ...d.toArray(), ...b.toArray());
        else position.push(...a.toArray(), ...b.toArray(), ...d.toArray());
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));

    geometry.computeVertexNormals();
    return mesh(geometry, 0, 0, 0, c);
  }
  function wedge(x0: number, x1: number, h0: number, h1: number, y: number, z: number, depth: number, c: number) {
    const sides = [z - depth / 2, z + depth / 2].flatMap((a) => [
      [x0, y, a],
      [x1, y, a],
      [x1, h1, a],
      [x0, h0, a],
    ]);
    return solid(
      sides,
      [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ],
      c,
    );
  }
  function hip(
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    h: number,
    wt: number,
    dt: number,
    c: number,
    seam: number,
  ) {
    const corners = (width: number, depth: number, height: number) =>
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([u, k]) => [x + (u * width) / 2, height, z + (k * depth) / 2]);
    const low = corners(w, d, y),
      high = corners(wt, dt, y + h);
    solid(
      [...low, ...high],
      [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ],
      c,
    );
    if (seam) low.forEach((a, i) => rod(a, high[i], 0.021, seam, 6));
  }
  function pitch(x0: number, x1: number, h0: number, h1: number, z: number, depth: number, t: number, c: number) {
    const dx = x1 - x0,
      dy = h1 - h0;
    const m = box((x0 + x1) / 2, (h0 + h1) / 2, z, Math.hypot(dx, dy), t, depth, c);
    m.rotation.z = Math.atan2(dy, dx);
    return m;
  }
  function steps(x: number, z: number, w = 1.3, n = 3, rise = 0.065, run = 0.145) {
    for (let i = 0; i < n; i++)
      box(x, ((i + 1) * rise) / 2, z - (i + 0.5) * run, w - i * 0.04, (i + 1) * rise, run + 0.002, i % 2 ? stone : ivory);
  }
  // Local façade coordinate system for vents, window bays, clocks and doorways.
  function face(x: number, z: number, a = 0) {
    const cs = Math.cos(a),
      sn = Math.sin(a);
    const point = (u: number, y: number, f = 0): Vec => [x + u * cs + f * sn, y, z - u * sn + f * cs];
    const slab = (u: number, y: number, f: number, w: number, h: number, d: number, c: number) =>
      box(...point(u, y, f), w, h, d, c, a);
    const round = (u: number, y: number, f: number, r: number, d: number, c: number, n = 32) =>
      rod(point(u, y, f - d / 2), point(u, y, f + d / 2), r, c, n);
    function window(u: number, y: number, w: number, h: number, frame = ivory, c = glass, divisions = 1) {
      slab(u, y, 0.014, w + 0.06, h + 0.06, 0.056, frame);
      slab(u, y, 0.051, w, h, 0.029, c);
      slab(u, y + h * 0.25, 0.069, w - 0.017, h * 0.43, 0.009, c === glass ? blueglass : lightglass);
      slab(u, y - h / 2 - 0.022, 0.057, w + 0.095, 0.053, 0.112, frame);
      for (let i = 1; i < divisions; i++) slab(u + (i / divisions - 0.5) * w, y, 0.079, 0.036, h, 0.03, frame);
    }
    return { point, slab, round, window };
  }
  function railing(x0: number, x1: number, z: number, y: number, n: number, post = steel, rail = oak, h = 0.29) {
    for (let i = 0; i <= n; i++) box(x0 + ((x1 - x0) * i) / n, y + h / 2, z, 0.026, h, 0.026, post);
    box((x0 + x1) / 2, y + h, z, x1 - x0 + 0.035, 0.038, 0.043, rail);
  }
  return { root, mesh, box, cylinder, rod, beam, solid, wedge, hip, pitch, steps, face, railing };
}

function delivery({ box, hip, steps, face, rod, cylinder, solid }: Tools) {
  const teal = 0x087f78,
    rib = 0x4db9a5,
    dark = 0x125760;
  // The post hall and its deep cornice.
  box(0, 0.105, -0.14, 4.3, 0.21, 2.39, shade);
  box(0, 1, -0.14, 4.15, 1.67, 2.31, ivory);
  box(0, 0.265, -0.14, 4.23, 0.105, 2.37, stone);
  box(0, 1.015, -0.14, 4.24, 0.09, 2.36, porcelain);
  box(0, 1.765, -0.14, 4.26, 0.12, 2.38, stone);
  box(0, 1.866, -0.14, 4.48, 0.09, 2.56, dark);
  hip(0, 1.908, -0.14, 4.52, 2.62, 0.57, 3.35, 0.16, teal, rib);
  box(0, 2.49, -0.14, 3.39, 0.065, 0.17, rib);
  for (const s of both) {
    const f = face(0, -0.14 + s * 1.155, s === 1 ? 0 : PI);
    const side = face(2.075 * s, -0.14, (s * PI) / 2);
    for (const level of [0.64, 1.384]) {
      for (const sign of both) {
        for (const x of [0.98, 1.655]) f.window(x * sign, level, 0.43, 0.45, dark, glass, 2);
      }
      for (const u of [-0.717, 0, 0.717]) side.window(u, level, 0.405, 0.45, dark, glass, 2);
      if (s < 0) f.window(0, level, 0.93, 0.45, dark, glass, 3);
    }
    for (const x of [0.885, 1.32, 1.737]) rod([s * x, 1.91, 1.16], [s * x * 0.87, 2.483, -0.06], 0.012, rib, 6);
  }
  // The tower has a recessed lobby below four clock faces.
  const z = 0.545;
  box(0, 0.115, z, 1.42, 0.23, 1.59, stone);
  box(0, 1.57, z, 1.225, 2.76, 1.45, porcelain);
  for (const s of both) box(s * 0.558, 1.35, 1.25, 0.115, 2.26, 0.115, stone);
  const f = face(0, 1.27);
  f.slab(0, 0.738, 0.021, 0.87, 1.12, 0.06, dark);
  f.slab(0, 0.708, 0.062, 0.675, 1, 0.03, glass);
  for (const s of both) f.slab(s * 0.17, 0.821, 0.086, 0.287, 0.73, 0.02, lightglass);
  f.slab(0, 0.68, 0.104, 0.028, 0.98, 0.026, teal);
  f.slab(0, 1.33, 0.135, 1.11, 0.103, 0.427, teal);
  f.slab(0, 1.294, 0.346, 1.14, 0.05, 0.035, gold);
  for (const u of [-0.286, 0, 0.286]) f.window(u, 1.853, 0.149, 0.59, stone, dark);
  steps(0, 1.837, 1.25, 3, 0.067, 0.179);
  box(0, 2.43, z, 1.44, 0.13, 1.59, dark);
  box(0, 2.523, z, 1.424, 0.065, 1.545, rib);
  box(0, 3.003, z, 1.25, 0.911, 1.445, ivory);
  for (let k = 0; k < 4; k++) {
    const a = (k * PI) / 2;
    const clock = face(0.625 * Math.sin(a), z + 0.7225 * Math.cos(a), a);
    const cy = 3.003;
    clock.round(0, cy, 0.035, 0.415, 0.09, dark);
    clock.round(0, cy, 0.089, 0.362, 0.041, gold);
    clock.round(0, cy, 0.12, 0.33, 0.032, porcelain);
    for (let i = 0; i < 12; i++) {
      const b = (i * PI) / 6;
      const r = i % 3 === 0 ? 0.235 : 0.272;
      const pt = (d: number) => clock.point(Math.sin(b) * d, cy + Math.cos(b) * d, 0.14);
      rod(pt(r), pt(0.302), i % 3 === 0 ? 0.018 : 0.011, steel, 5);
    }
    for (const [b, l] of [
      [-PI * 0.303, 0.178],
      [PI * 0.333, 0.253],
    ]) {
      rod(clock.point(0, cy, 0.155), clock.point(Math.sin(b) * l, cy + l * Math.cos(b), 0.155), 0.026, 0x142e3d, 8);
    }
    clock.round(0, cy, 0.178, 0.04, 0.029, teal);
  }
  box(0, 3.483, z, 1.392, 0.092, 1.58, stone);
  box(0, 3.566, z, 1.585, 0.095, 1.77, dark);
  hip(0, 3.61, z, 1.64, 1.815, 0.651, 0.43, 0.47, teal, rib);
  box(0, 4.28, z, 0.5, 0.08, 0.525, rib);
  cylinder(0, 4.527, z, 0.026, 0.489, steel, 8);
  cylinder(0, 4.759, z, 0.045, 0.055, gold, 10);
  // A folded pennant with two shallow creases.
  for (const [a, b, za, zb, topA, topB, c] of [
    [0, 0.324, z, z + 0.09, 4.724, 4.653, 0xffb34c],
    [0.323, 0.633, z + 0.09, z + 0.022, 4.653, 4.681, 0xee7d30],
  ]) {
    const vertices = [-0.013, 0.013].flatMap((d) => [
      [a, topA, za + d],
      [a, topA - 0.243, za + d],
      [b, topB - 0.203, zb + d],
      [b, topB, zb + d],
    ]);
    solid(
      vertices,
      [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ],
      c,
    );
  }
}

function research({ box, mesh, cylinder, rod, steps, face, railing }: Tools) {
  const violet = 0x7869a1,
    plum = 0x40396a,
    lavender = 0xb5a2e8;
  const x = -0.396,
    z = -0.193;
  box(0, 0.092, -0.043, 4.09, 0.184, 2.678, stone);
  box(0, 0.775, -0.043, 3.915, 1.235, 2.515, porcelain);
  box(0, 1.362, -0.043, 4.055, 0.16, 2.678, plum);
  box(0, 1.474, -0.043, 4.196, 0.09, 2.768, ivory);
  for (const s of both) {
    const f = face(0, -0.043 + s * 1.2575, s > 0 ? 0 : PI);
    const side = face(s * 1.9575, -0.043, (s * PI) / 2);
    for (let j = 0; j < 3; j++) side.window((j - 1) * 0.77, 0.805, 0.53, 0.612, plum, glass, 2);
    for (const i of [-1.415, -0.721, 0.721, 1.415]) f.window(i, 0.816, 0.415, 0.594, stone, glass);
    f.slab(0, 0.728, 0.06, 0.775, 1.049, 0.137, plum);
    f.slab(0, 0.693, 0.153, 0.598, 0.967, 0.055, blueglass);
    f.slab(0, 0.687, 0.19, 0.031, 0.96, 0.03, gold);
    f.slab(0, 1.253, 0.16, 1.01, 0.11, 0.346, violet);
  }
  steps(0, 1.74, 1.146, 3, 0.06, 0.159);
  railing(-1.89, 1.89, 1.204, 1.523, 9, plum, gold, 0.246);
  railing(-1.89, 1.89, -1.34, 1.523, 9, plum, gold, 0.246);
  for (const index of [-1, 1]) {
    box(index * 1.89, 1.769, -0.07, 0.036, 0.039, 2.52, gold);
    box(index * 1.89, 1.643, -0.13, 0.029, 0.243, 0.029, plum);
  }
  cylinder(x, 1.884, z, 1.124, 0.738, ivory, 32);
  cylinder(x, 1.619, z, 1.197, 0.148, lavender, 32);
  for (let j = 0; j < 16; j++) {
    const a = (j * PI) / 8;
    box(x + 1.117 * Math.sin(a), 1.928, z + 1.117 * Math.cos(a), 0.269, 0.28, 0.023, plum, a);
  }
  cylinder(x, 2.201, z, 1.219, 0.138, plum, 32);
  cylinder(x, 2.276, z, 1.21, 0.045, gold, 32);
  const y = 2.293,
    r = 1.18;
  // The rotating slit cuts across both halves of the dome.
  const az = 1.471,
    dir = [Math.sin(az), Math.cos(az)];
  const dome = mesh(new THREE.SphereGeometry(r, 32, 12, 0, 2 * PI, 0, PI / 2), x, y, z, violet);
  dome.rotation.y = az;
  const up = (d: number, b: number): Vec => [x + dir[0] * d * Math.cos(b), y + d * Math.sin(b), z + dir[1] * d * Math.cos(b)];
  for (let i = 0; i < 20; i++) {
    const a = ((i + 0.5) * PI) / 20;
    const strip = box(...up(1.166, a), 0.481, 0.062, 0.203, plum, az);
    strip.rotateX(PI / 2 - a);
    for (const k of both) {
      const edge = box(...up(1.184, a), 0.035, 0.055, 0.21, lavender, az);
      edge.rotateX(PI / 2 - a);
      edge.translateX(0.243 * k);
    }
  }
  const ray = (d: number) => up(1.14 * d, 0.547);
  for (const [a, b, radius, c] of [
    [0.76, 1.245, 0.282, plum],
    [1.234, 1.37, 0.344, lavender],
    [1.35, 2.023, 0.254, violet],
    [1.44, 1.53, 0.263, gold],
    [1.948, 2.072, 0.311, plum],
    [2.071, 2.111, 0.302, lavender],
    [2.107, 2.12, 0.243, 0x172f51],
    [2.119, 2.126, 0.158, 0x60c8dd],
  ])
    rod(ray(a), ray(b), radius, c, 24);
  // A brass tracking instrument on the deck.
  cylinder(1.464, 1.619, -0.724, 0.242, 0.19, plum, 12);
  cylinder(1.464, 1.947, -0.724, 0.043, 0.675, steel, 8);
  rod([1.388, 2.207, -0.905], [1.579, 2.335, -0.456], 0.09, gold, 12);
}

function review({ box, face, steps, railing, pitch, wedge }: Tools) {
  const blue = 0x477d9d,
    sky = 0x7dc0dd,
    ink = 0x244967;
  box(0, 0.112, -0.091, 4.266, 0.224, 2.826, stone);
  const f = face(0, 1.05);
  box(0, 1.128, -0.155, 4.046, 1.842, 2.41, ink);
  // Glazed stacks with a double-height atrium between the two volumes.
  for (const s of both) {
    const side = face(s * 2.023, -0.155, (s * PI) / 2);
    for (const a of [-0.706, 0, 0.706]) {
      side.window(a, 1.109, 0.525, 1.486, sky, blueglass, 2);
      side.slab(a, 1.271, 0.08, 0.524, 0.06, 0.095, ivory);
    }
    for (const u of [-1.05, -0.35, 0.35, 1.05]) side.slab(u, 1.166, 0.128, 0.066, 1.872, 0.226, porcelain);
  }
  f.slab(0, 1.232, 0.013, 0.975, 1.79, 0.085, blueglass);
  f.slab(0, 1.602, 0.067, 1.025, 0.76, 0.03, lightglass);
  f.slab(0, 0.755, 0.075, 0.862, 1.074, 0.042, glass);
  for (const side of both) {
    f.slab(0.551 * side, 1.128, 0.197, 0.126, 1.842, 0.37, ivory);
    f.slab(0.209 * side, 0.759, 0.12, 0.375, 0.951, 0.026, blueglass);
    f.slab(0.07 * side, 0.701, 0.161, 0.033, 0.252, 0.053, gold);
  }
  f.slab(0, 1.27, 0.312, 1.45, 0.096, 0.625, blue);
  f.slab(0, 1.261, 0.623, 1.436, 0.046, 0.018, sky);
  steps(0, 1.838, 1.321, 3, 0.074, 0.202);
  // Open stacks provide scale from the front.
  const spines = [0xe3a354, 0x70b8c6, ivory, 0xe38166, 0x8ca9db, 0x70aaa4];
  for (const sign of both) {
    const center = sign * 1.295;
    f.slab(center, 1.14, 0.047, 1.269, 1.735, 0.077, glass);
    for (let k = 0; k < 4; k++) {
      f.slab(center, 0.344 + 0.406 * k, 0.155, 1.3, 0.062, 0.25, oak);
      for (let j = 0; j < 8; j++) {
        const ht = 0.212 + ((j * 7 + k * 11 + sign + 1) % 5) * 0.023;
        f.slab(
          center + (j - 3.5) * 0.147,
          0.376 + 0.406 * k + ht / 2,
          0.143,
          0.129,
          ht,
          0.151,
          spines[(j + k * 3 + (sign + 1)) % spines.length],
        );
      }
    }
    for (const j of [-1, 1]) f.slab(center + 0.623 * j, 1.129, 0.154, 0.079, 1.742, 0.229, porcelain);
  }
  const back = face(0, -1.36, PI);
  for (let j = -2; j <= 2; j++) back.window(j * 0.721, 1.126, 0.56, 1.38, sky, blueglass, 2);
  box(0, 2.05, -0.057, 4.322, 0.177, 2.927, ivory);
  box(0, 2.17, -0.057, 4.194, 0.105, 2.861, blue);
  // A stepped reading room with a raked canopy and rooftop terrace.
  box(-0.37, 2.629, -0.277, 3.187, 0.904, 1.982, blueglass);
  const upper = face(-0.37, 0.714);
  upper.slab(0, 2.761, 0.015, 3.09, 0.506, 0.045, lightglass);
  for (let j = -3; j <= 3; j++) upper.slab(j * 0.502, 2.683, 0.097, 0.056, 0.974, 0.226, ivory);
  for (const s of both) {
    const side = face(-0.37 + s * 1.5935, -0.277, (s * PI) / 2);
    side.window(0, 2.637, 1.717, 0.646, ink, blueglass, 4);
  }
  wedge(-1.98, 1.239, 3.424, 3.122, 3.04, -0.277, 2.025, ink);
  pitch(-2.148, 1.424, 3.49, 3.159, -0.277, 2.45, 0.151, porcelain);
  pitch(-2.172, 1.446, 3.56, 3.223, -0.277, 2.504, 0.068, blue);
  for (let j = 0; j < 6; j++) {
    const x = -1.711 + j * 0.468;
    pitch(x, x + 0.389, 3.536 - j * 0.044, 3.5 - j * 0.044, -0.273, 1.38, 0.081, ink);
    pitch(x + 0.035, x + 0.355, 3.572 - j * 0.044, 3.542 - j * 0.044, -0.273, 1.265, 0.027, sky);
  }
  railing(-1.945, 1.949, 1.221, 2.232, 11, ink, steel, 0.293);
  for (let k = 0; k < 4; k++) {
    const p = 1.02 - 0.665 * k;
    box(1.953, 2.379, p, 0.032, 0.293, 0.032, ink);
  }
  box(1.953, 2.525, -0.042, 0.044, 0.04, 2.53, steel);
}

function commons({ box, pitch, cylinder, beam, steps, rod, railing }: Tools) {
  const green = 0x54846b,
    dark = 0x216449,
    lime = 0x8dc570,
    wood = 0xd99554;
  box(0, 0.082, -0.109, 4.044, 0.164, 2.826, walnut);
  for (let j = 0; j < 16; j++) box((j - 7.5) * 0.259, 0.18, -0.109, 0.253, 0.061, 2.861, wood);
  steps(0, 1.781, 1.75, 3, 0.069, 0.16);
  for (const side of both) {
    const x = side * 1.817;
    for (const z of [-1.327, -0.14, 1.042]) {
      box(x, 1.044, z, 0.164, 1.907, 0.167, walnut);
      box(x, 0.362, z, 0.238, 0.319, 0.233, stone);
      box(x, 1.824, z, 0.234, 0.158, 0.227, wood);
      if (z !== -0.14) {
        beam([x, 1.39, z], [x * 0.714, 1.978, z], 0.105, 0.101, oak);
        beam([x, 1.36, z], [x, 1.978, z + (z < 0 ? 0.55 : -0.55)], 0.103, 0.11, oak);
      }
    }
    box(x, 1.951, -0.14, 0.15, 0.158, 3.02, walnut);
    for (const z of [-1.327, 1.065]) {
      if (side === 1) box(0, 1.947, z, 3.889, 0.146, 0.205, wood);
      beam([x, 1.916, z], [0, 2.929, z], 0.143, 0.127, oak);
      beam([x * 0.51, 1.962, z], [0, 2.804, z], 0.089, 0.095, oak);
      if (side === 1) box(0, 2.423, z, 0.124, 0.865, 0.122, walnut);
    }
    // Standing seams wrap the roof and end in warm timber fascia.
    const l = side < 0 ? -2.204 : 0,
      r = side > 0 ? 2.204 : 0;
    const lh = side < 0 ? 1.849 : 3.043,
      rh = side > 0 ? 1.849 : 3.043;
    pitch(l, r, lh, rh, -0.143, 3.178, 0.138, dark);
    for (let i = 0; i < 8; i++) {
      pitch(l, r, lh + 0.068, rh + 0.068, -1.519 + i * 0.394, 0.371, 0.079, i % 2 ? green : 0x64896c);
      pitch(l, r, lh + 0.1, rh + 0.1, -1.713 + i * 0.394, 0.033, 0.062, lime);
    }
    for (const s of both) pitch(l, r, lh, rh, -0.143 + s * 1.565, 0.089, 0.174, wood);
  }
  box(0, 3.148, -0.143, 0.172, 0.119, 3.275, dark);
  // Shared table, benches, place settings and pendants.
  for (const side of both) {
    box(side * 0.839, 0.489, -0.21, 0.099, 0.572, 0.764, walnut);
    box(side * 0.839, 0.277, -0.21, 0.169, 0.122, 1.966, walnut);
    box(0, 0.465, -0.21 + side * 0.758, 2.539, 0.109, 0.358, ivory);
    for (const k of both) box(0.84 * k, 0.373, -0.21 + side * 0.758, 0.137, 0.169, 0.324, walnut);
    rod([side * 0.729, 2.53, -0.21], [side * 0.729, 1.67, -0.21], 0.023, walnut, 8);
    cylinder(side * 0.729, 1.675, -0.21, 0.224, 0.161, dark, 12, 0.085);
    cylinder(side * 0.729, 1.583, -0.21, 0.159, 0.075, gold, 12);
  }
  box(0, 0.795, -0.21, 2.848, 0.098, 0.899, oak);
  box(0, 0.856, -0.21, 2.859, 0.051, 0.902, 0xf0bb78);
  for (let j = 0; j < 3; j++) {
    box(-0.861 + j * 0.872, 0.89, -0.165, 0.425, 0.016, 0.319, ivory, 0.132 * (j - 1));
    cylinder(-1.147 + j * 0.873, 0.982, -0.362, 0.074, 0.189, j === 1 ? gold : green, 12);
  }
  // A glazed windbreak closes the back of the pavilion.
  box(0, 1.28, -1.378, 3.539, 1.313, 0.059, lightglass);
  for (let i = -2; i <= 2; i++) box(i * 0.562, 1.28, -1.341, 0.051, 1.313, 0.064, oak);
  railing(-1.713, 1.713, -1.345, 0.217, 10, oak, wood, 0.643);
  for (let i = 0; i < 7; i++) box(-1.542 + 0.514 * i, 0.699, -1.347, 0.27, 0.898, 0.086, i % 2 ? oak : wood);
}

function proposals({ box, steps, face, pitch, wedge, cylinder }: Tools) {
  const brick = 0xc56747,
    tea = 0x9a4435,
    apricot = 0xf1ad72,
    copper = 0xc75e3a;
  box(0, 0.088, -0.148, 4.158, 0.176, 2.599, shade);
  box(0, 1.13, -0.148, 4.06, 1.932, 2.471, brick);
  box(0, 0.261, -0.148, 4.093, 0.172, 2.506, stone);
  const f = face(0, 1.0875);
  const back = face(0, -1.3835, PI);
  for (const s of both) {
    const side = face(2.03 * s, -0.148, (s * PI) / 2);
    for (let j = -1; j <= 1; j++) {
      side.window(j * 0.779, 1.131, 0.524, 1.166, ivory, glass, 2);
      side.slab(j * 0.779, 1.211, 0.087, 0.517, 0.052, 0.056, ivory);
      side.slab(j * 0.779, 1.812, 0.029, 0.647, 0.074, 0.085, apricot);
    }
  }
  for (let j = 0; j < 4; j++) f.slab((j - 1.5) * 1.303, 1.147, 0.048, 0.151, 1.891, 0.107, apricot);
  for (let j = -1; j <= 1; j++) {
    const x = j * 1.35;
    back.window(x, 1.126, 0.869, 1.153, ivory, glass, 3);
    if (j !== 0) {
      f.window(x, 0.975, 0.896, 1.123, ivory, glass, 3);
      f.slab(x, 1.129, 0.078, 0.881, 0.048, 0.047, ivory);
      f.slab(x, 0.385, 0.124, 1.062, 0.104, 0.204, tea);
    }
    f.slab(x, 1.786, 0.028, 0.98, 0.256, 0.078, tea);
    for (let k = -1; k <= 1; k++) f.slab(x + k * 0.317, 1.782, 0.079, 0.283, 0.165, 0.033, lightglass);
  }
  f.slab(0, 0.84, 0.048, 0.921, 1.388, 0.113, tea);
  f.slab(0, 0.829, 0.113, 0.733, 1.292, 0.046, glass);
  for (const sign of both) f.slab(sign * 0.183, 0.941, 0.16, 0.31, 0.949, 0.054, blueglass);
  f.slab(0, 0.824, 0.179, 0.053, 1.275, 0.054, apricot);
  steps(0, 1.744, 1.176, 3, 0.061, 0.17);
  const awning = box(0, 1.493, 1.424, 1.348, 0.068, 0.579, apricot);
  awning.rotation.x = 0.26;
  for (let j = 0; j < 7; j++) {
    const color = j % 2 ? porcelain : copper,
      x = (j - 3) * 0.189;
    const panel = box(x, 1.534, 1.424, 0.189, 0.029, 0.578, color);
    panel.rotation.x = 0.26;
    box(x, 1.381, 1.702, 0.189, 0.142, 0.044, color);
  }
  box(0, 2.027, -0.152, 4.18, 0.149, 2.58, tea);
  // North-light sawtooth roof with high vertical glass and masonry end walls.
  for (let j = -1; j <= 1; j++) {
    const x = 1.36 * j;
    wedge(x - 0.67, x + 0.654, 2.196, 2.924, 2.066, -0.147, 2.418, brick);
    pitch(x - 0.721, x + 0.719, 2.211, 3.001, -0.147, 2.697, 0.116, copper);
    for (const s of both) pitch(x - 0.733, x + 0.728, 2.214, 3.015, -0.147 + s * 1.338, 0.065, 0.158, porcelain);
    for (let k = 0; k < 5; k++) pitch(x - 0.706, x + 0.698, 2.271, 3.042, -1.182 + k * 0.517, 0.036, 0.047, apricot);
    for (let k = 0; k < 5; k++) {
      const z = -1.051 + 0.449 * k;
      box(x + 0.659, 2.529, z, 0.032, 0.533, 0.418, glass);
      box(x + 0.682, 2.556, z, 0.02, 0.429, 0.366, lightglass);
    }
    box(x + 0.674, 2.925, -0.147, 0.064, 0.096, 2.679, ivory);
    // Masonry stripe above the steel frame.
    for (let k = 0; k < 3; k++) box(x + 0.085 + k * 0.16, 2.282, 1.067, 0.08, 0.183, 0.044, tea);
  }
  cylinder(-1.711, 2.947, -0.963, 0.171, 1.378, tea, 16, 0.133);
  cylinder(-1.711, 3.58, -0.963, 0.177, 0.184, apricot, 16);
  cylinder(-1.711, 3.684, -0.963, 0.183, 0.047, tea, 16);
  cylinder(-1.711, 3.711, -0.963, 0.126, 0.009, slate, 16);
}

// A stepped steel and glass office campus with a column-free lobby.
function office({ box, face, steps, railing }: Tools) {
  const aluminum = 0xa1c2c6,
    steel = 0x274e5b,
    glass = 0x486e7b,
    ash = 0xd39a60;
  box(0, 0.12, -0.1, 4.19, 0.24, 2.63, stone);
  for (const [x, z, w, d, stories] of [
    [-0.72, -0.27, 2.53, 2.2, 4],
    [1.25, 0.04, 1.46, 2.33, 2],
  ]) {
    for (let j = 0; j < stories; j++) {
      const y = 0.28 + j * 0.816;
      box(x, y + 0.381, z, w, 0.763, d, j % 2 ? glass : steel);
      for (const side of both) {
        const front = face(x, z + (side * d) / 2, side > 0 ? 0 : PI);
        const flank = face(x + (side * w) / 2, z, (side * PI) / 2);
        front.slab(0, y + 0.589, 0.009, w, 0.224, 0.014, lightglass);
        flank.slab(0, y + 0.589, 0.009, d, 0.224, 0.014, lightglass);
        for (let i = 0; i <= 4; i++) flank.slab(d * (i / 4 - 0.5), y + 0.381, 0.023, 0.046, 0.775, 0.062, aluminum);
        for (let i = 0; i <= 5; i++)
          front.slab(w * (i / 5 - 0.5), y + 0.381, 0.052, 0.052, 0.775, 0.116, side > 0 ? ash : aluminum);
      }
      box(x, y + 0.782, z, w + 0.201, 0.091, d + 0.201, porcelain);
    }
    const roof = 0.28 + stories * 0.816;
    box(x, roof + 0.03, z, w - 0.13, 0.062, d - 0.13, aluminum);
    box(x, roof + 0.17, z - 0.173, w * 0.58, 0.232, 0.786, porcelain);
    for (let j = 0; j < 5; j++) box(x, roof + 0.285, z - 0.43 + j * 0.135, w * 0.52, 0.034, 0.063, steel);
    railing(x - w / 2, x + w / 2, z + d / 2, roof, 6, steel, steel, 0.17);
  }
  steps(-0.63, 1.64, 1.497, 4, 0.067, 0.192);
  box(-0.63, 1.13, 1.25, 1.92, 0.105, 0.881, steel);
  for (const side of both) box(-0.63 + side * 0.827, 0.66, 1.456, 0.058, 0.924, 0.077, ivory);
}

// Tall roller doors, fluted zinc panels and two roof vents distinguish production.
function factory({ box, face, steps, pitch, cylinder }: Tools) {
  const zinc = 0x667d81,
    steel = 0x3a5662,
    bay = 0xd19251;
  box(0, 0.084, -0.204, 4.372, 0.168, 2.783, stone);
  box(0, 1.02, -0.203, 4.218, 1.89, 2.688, steel);
  for (const s of both) {
    const wall = face(2.109 * s, -0.203, (s * PI) / 2);
    for (let j = 0; j < 16; j++) wall.slab(-1.236 + j * 0.164, 0.849, 0.01, 0.075, 1.46, 0.05, zinc);
    for (let i = 0; i < 4; i++) wall.window(-0.945 + i * 0.63, 1.744, 0.528, 0.248, ivory);
    const front = face(0, 1.141);
    front.slab(s * 1.03, 1, 0.067, 1.855, 1.73, 0.095, ivory);
    front.slab(s * 1.03, 0.872, 0.135, 1.602, 1.457, 0.145, zinc);
    for (let i = 0; i < 6; i++) front.slab(s * 1.03, 0.248 + i * 0.211, 0.225, 1.504, 0.126, 0.047, steel);
    front.slab(s * 1.03, 1.653, 0.252, 1.86, 0.104, 0.321, bay);
    steps(s * 1.03, 1.782, 1.62, 2, 0.081, 0.222);
    pitch(s < 0 ? -2.218 : 0, s < 0 ? 0 : 2.218, s < 0 ? 2 : 2.055, s < 0 ? 2.055 : 2, -0.203, 2.914, 0.156, zinc);
    for (let j = 0; j < 8; j++) box(s * (0.148 + j * 0.273), 2.136, -0.203, 0.04, 0.062, 2.832, steel);
    cylinder(1.325 * s, 2.375, -0.41, 0.383, 0.546, ivory, 16);
    cylinder(1.325 * s, 2.665, -0.41, 0.426, 0.073, zinc, 16);
    cylinder(1.325 * s, 2.709, -0.41, 0.313, 0.027, steel, 16);
  }
}
// A high central roof and lower loading canopy make the depot recognizable from above.
function depot({ box, face, wedge, pitch, beam, steps }: Tools) {
  const zinc = 0x43828e,
    rib = 0x7ab1b8,
    ochre = 0xe7a451;
  box(0, 0.091, -0.13, 4.423, 0.182, 2.986, stone);
  box(0, 0.987, -0.413, 4.176, 1.887, 2.125, ivory);
  for (const side of both) {
    const left = side === -1;
    const x0 = left ? -2.134 : 0,
      x1 = left ? 0 : 2.134;
    const y0 = left ? 1.947 : 2.853,
      y1 = left ? 2.853 : 1.947;
    wedge(x0, x1, y0, y1, 1.901, -0.411, 2.207, ochre);
    pitch(x0, x1, y0, y1, -0.411, 2.463, 0.124, zinc);
    for (let i = 0; i <= 6; i++) pitch(x0, x1, y0 + 0.076, y1 + 0.076, -1.583 + i * 0.391, 0.046, 0.061, rib);
    const wall = face(side * 2.088, -0.413, (side * PI) / 2);
    for (let i = -1; i <= 1; i++) wall.window(i * 0.67, 1.159, 0.496, 0.881, steel);
    box(side * 1.984, 1.012, 0.705, 0.113, 1.721, 0.113, steel);
    beam([side * 1.984, 1.254, 0.713], [side * 1.984, 1.708, 1.413], 0.064, 0.064, steel);
  }
  box(0, 2.91, -0.411, 0.165, 0.126, 2.513, steel);
  const front = face(0, 0.66);
  for (let i = -2; i <= 2; i++) front.window(i * 0.397, 2.109, 0.298, 0.233, ivory);
  front.window(1.247, 1.034, 0.967, 0.874, zinc, glass, 2);
  front.slab(-0.714, 0.928, 0.047, 2.023, 1.537, 0.128, steel);
  for (let i = 0; i < 7; i++) front.slab(-0.714, 0.301 + i * 0.209, 0.121, 1.887, 0.181, 0.038, blueglass);
  box(0, 1.723, 1.012, 4.393, 0.086, 0.86, zinc);
  box(0, 1.698, 1.459, 4.391, 0.188, 0.103, ochre);
  steps(-0.714, 1.873, 2.003, 3, 0.061, 0.178);
  // Three parcels stacked on a timber pallet underneath the canopy.
  box(1.176, 0.25, 1.217, 1.198, 0.156, 0.822, walnut);
  for (const [x, y] of [
    [0.894, 0.593],
    [1.475, 0.593],
    [1.165, 1.107],
  ]) {
    box(x, y, 1.24, 0.561, 0.507, 0.565, oak);
    box(x, y, 1.24, 0.134, 0.518, 0.576, stone);
    box(x + 0.161, y + 0.089, 1.527, 0.122, 0.096, 0.016, porcelain);
  }
}

const places = { research, review, delivery, commons, proposals, office, factory, depot };
export function makeLandmark(id: Building) {
  const t = tools(id);
  places[id](t);
  return t.root;
}
