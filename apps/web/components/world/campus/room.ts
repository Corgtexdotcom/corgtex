// One coordinate system for the rooms, so picking a different circle
// changes the surroundings without making the desks or people jump.
import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

import { bake, buildingType, model, seed, type Seat, type Site } from "./scene";

const palette = {
  depot: ["#337e8c", "#abd9d7", "#1b5367", "#ec9745"],
  office: ["#317684", "#cce3e1", "#25535d", "#d69750"],
  factory: ["#617b81", "#d1e1de", "#2b4659", "#eaa24b"],
  delivery: ["#008879", "#8cdac7", "#145e61", "#eaac53"],
  review: ["#3976ba", "#a4d2ef", "#334f82", "#ee945c"],
  research: ["#8271be", "#cfc0ed", "#574782", "#eda555"],
  proposals: ["#d66a40", "#fdcca3", "#98452d", "#33918a"],
  commons: ["#568b5b", "#bcde97", "#285843", "#d78b4b"],
};
export function createRoom(site: Pick<Site, "id" | "name" | "kind">, seats: readonly Seat[]) {
  const id = buildingType(site);
  const room = new T.Group();
  const anchors: T.Vector3[] = new Array(seats.length);
  const animated: ((t: number) => void)[] = [];
  const [accent, pale, deep, pop] = palette[id];
  const group = new T.Group();
  group.name = "studio-" + id;
  const white = "#fff9ec",
    ice = "#d8e7e3",
    ink = "#233948",
    black = "#192334",
    wood = "#d89b60",
    honey = "#ebbc85",
    darkWood = "#906143",
    gold = "#ecaa42",
    blue = "#416f8f",
    lemon = "#f7d369",
    coral = "#e06a4f",
    leaf = "#3a8860",
    lightLeaf = "#83b452";
  const mats = new Map<string, T.MeshLambertMaterial>();
  const boxGeo = new T.BoxGeometry(1, 1, 1);
  const ovalGeo = new T.SphereGeometry(1, 10, 7);
  const cylinderGeo = new T.CylinderGeometry(1, 1, 1, 14);
  function add(parent: T.Group, geo: T.BufferGeometry, color: string, x: number, y: number, z: number) {
    if (!mats.has(color)) mats.set(color, new T.MeshLambertMaterial({ color }));
    const m = new T.Mesh(geo, mats.get(color));
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  function part(parent: T.Group, x: number, y: number, z: number, yaw = 0) {
    const g = new T.Group();
    parent.add(g);
    g.position.set(x, y, z);
    g.rotation.y = yaw;
    return g;
  }
  function box(p: T.Group, c: string, x: number, y: number, z: number, w: number, h: number, d: number, r = 0) {
    if (r) return add(p, new RoundedBoxGeometry(w, h, d, 1, r), c, x, y, z);
    const m = add(p, boxGeo, c, x, y, z);
    m.scale.set(w, h, d);
    return m;
  }
  function oval(p: T.Group, c: string, x: number, y: number, z: number, w: number, h: number, d: number) {
    const m = add(p, ovalGeo, c, x, y, z);
    m.scale.set(w, h, d);
    return m;
  }
  function cyl(p: T.Group, c: string, x: number, y: number, z: number, r: number, h: number, end = r) {
    if (end !== r) return add(p, new T.CylinderGeometry(end, r, h, 14), c, x, y, z);
    const m = add(p, cylinderGeo, c, x, y, z);
    m.scale.set(r, h, r);
    return m;
  }
  function bar(p: T.Group, c: string, x: number, y: number, z: number, a: number, b: number, d: number, r: number) {
    const dx = a - x,
      dy = b - y,
      dz = d - z,
      len = Math.hypot(dx, dy, dz);
    const m = cyl(p, c, (x + a) / 2, (y + b) / 2, (z + d) / 2, r, len);
    m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(dx / len, dy / len, dz / len));
    return m;
  }
  function plant(p: T.Group, x: number, y: number, z: number, h: number, planter = white) {
    const g = part(p, x, y, z);
    g.scale.setScalar(h);
    cyl(g, planter, 0, 0.145, 0, 0.145, 0.29, 0.183);
    cyl(g, planter, 0, 0.292, 0, 0.193, 0.047);
    cyl(g, darkWood, 0, 0.318, 0, 0.168, 0.012);
    for (let j = 0; j < 7; j++) {
      const angle = j * 2.4,
        r = 0.24 - j * 0.02,
        X = Math.cos(angle) * r,
        Z = Math.sin(angle) * r,
        Y = 0.54 + 0.058 * j;
      bar(g, "#42734c", 0, 0.311, 0, X * 0.68, Y - 0.03, Z * 0.68, 0.012);
      const l = oval(g, [leaf, lightLeaf, "#226e59", "#61a868"][j % 4], X, Y, Z, 0.086, 0.19, 0.045);
      l.rotation.order = "YXZ";
      l.rotation.y = Math.PI / 2 - angle;
      l.rotation.x = 1.04 - 0.11 * j;
    }
  }
  function mug(p: T.Group, x: number, y: number, z: number, c: string) {
    cyl(p, c, x, y + 0.118, z, 0.105, 0.232, 0.119);
    cyl(p, "#603d27", x, y + 0.236, z, 0.098, 0.01);
    add(p, new T.TorusGeometry(0.072, 0.02, 6, 12), c, x + 0.115, y + 0.114, z);
  }
  function books(p: T.Group, x: number, y: number, z: number, n: number) {
    for (let i = 0; i < n; i++) {
      const h = 0.33 + 0.066 * ((i * 5) % 4);
      const g = part(p, x + i * 0.142, y, z);
      box(g, [deep, accent, white, pop, pale, blue][i % 6], 0, h / 2, 0, 0.129, h, 0.29);
      box(g, [white, pale, gold][i % 3], 0, h - 0.085, 0.147, 0.115, 0.028, 0.012);
    }
  }
  function clock(p: T.Group, x: number, y: number, z: number, r: number) {
    const g = part(p, x, y, z);
    g.scale.setScalar(r);
    cyl(g, deep, 0, 0, 0, 1, 0.24).rotation.x = Math.PI / 2;
    cyl(g, white, 0, 0, 0.128, 0.88, 0.043).rotation.x = Math.PI / 2;
    for (let j = 0; j < 12; j++) {
      const a = (j * Math.PI) / 6;
      box(g, ink, 0.75 * Math.sin(a), 0.75 * Math.cos(a), 0.162, 0.047, 0.12, 0.026).rotation.z = -a;
    }
    bar(g, ink, 0, 0, 0.192, -0.39, 0.31, 0.192, 0.044);
    bar(g, ink, 0, 0, 0.194, 0.55, 0.22, 0.194, 0.037);
    oval(g, coral, 0, 0, 0.209, 0.104, 0.104, 0.054);
    return g;
  }

  // A pale stepped model base with an inlaid oak floor.
  box(group, "#bfced0", 0, -0.403, 0, 11.38, 0.234, 7.8, 0.112);
  box(group, "#f5f3e7", 0, -0.211, 0, 11.6, 0.367, 8, 0.132);
  box(group, wood, 0, -0.073, 0, 11.37, 0.13, 7.77, 0.05);
  for (let i = 0; i < 19; i++) {
    const z = -3.6 + i * 0.399;
    let x = -5.61;
    for (let j = 0; x < 5.6; j++) {
      const w = Math.min(5.61 - x, j ? 3.94 : 1.45 + (i % 3) * 1.18);
      box(group, ["#edcca2", "#f1cfa1", "#edc89d", "#f2d2aa"][(i * 5 + j) % 4], x + w / 2, -0.025, z, w - 0.012, 0.05, 0.388);
      x += w;
    }
  }
  // Window, wall returns and built-in shelves
  box(group, "#f3eddf", 0, 1.35, -3.782, 11.48, 2.7, 0.29, 0.061);
  box(group, "#fff9e9", 0, 2.69, -3.778, 11.52, 0.19, 0.37, 0.064);
  box(group, deep, 0, 1.68, -3.604, 5.55, 2.09, 0.1, 0.046);
  box(group, "#a5d5ed", 0, 1.68, -3.539, 5.35, 1.91, 0.066);
  box(group, "#cce9ef", 0, 1.201, -3.491, 5.35, 0.936, 0.04);
  for (let i = 0; i < 13; i++) {
    const h = 0.1 + ((i * 17) % 9) * 0.067;
    box(group, ["#7eb7c5", "#a1c8cf", "#b2d2cf"][i % 3], -2.39 + i * 0.397, 0.756 + h / 2, -3.457, 0.406, h, 0.03);
  }
  for (const x of [-1.79, -1.55, -1.3, 0.41, 0.68, 0.91]) {
    oval(
      group,
      "#effafb",
      x,
      2.04 + (x === -1.55 || x === 0.68 ? 0.096 : 0),
      -3.48,
      0.251,
      x === -1.55 || x === 0.68 ? 0.19 : 0.095,
      0.05,
    );
  }
  for (const x of [-2.66, -0.92, 0.92, 2.66]) box(group, white, x, 1.71, -3.398, 0.092, 1.956, 0.16);
  box(group, white, 0, 2.33, -3.391, 5.34, 0.076, 0.14);
  box(group, honey, 0, 0.73, -3.384, 5.62, 0.13, 0.49, 0.026);
  box(group, deep, 0, 0.35, -3.494, 5.52, 0.65, 0.29, 0.026);
  for (let i = 0; i < 24; i++) box(group, accent, -2.565 + i * 0.223, 0.37, -3.333, 0.07, 0.609, 0.05);
  plant(group, -1.95, 0.796, -3.319, 0.73, white);
  plant(group, 1.82, 0.796, -3.3, 0.58, coral);
  for (const dir of [-1, 1]) {
    const x = dir * 4.141;
    box(group, darkWood, x, 1.267, -3.562, 2.588, 2.534, 0.171);
    box(group, dir < 0 ? deep : pale, x, 1.729, -3.449, 2.49, 1.48, 0.093);
    box(group, wood, x, 0.465, -3.263, 2.58, 0.91, 0.628, 0.044);
    for (const j of [-1, 1]) {
      box(group, honey, x + j * 0.633, 0.483, -2.909, 1.236, 0.776, 0.108, 0.035);
      box(group, darkWood, x + j * 0.15, 0.659, -2.831, 0.074, 0.11, 0.05, 0.02);
      box(group, honey, x + j * 1.24, 1.74, -3.256, 0.099, 1.656, 0.55);
    }
    for (const h of [0.938, 2.52]) box(group, honey, x, h, -3.246, 2.59, 0.118, 0.594, 0.022);
    if (dir < 0) {
      box(group, honey, x, 1.712, -3.249, 2.49, 0.1, 0.58, 0.019);
      books(group, x - 1.046, 1.764, -3.154, 8);
      for (let i = 0; i < 3; i++) box(group, [pale, pop, ice][i], x + 0.61, 1.823 + i * 0.112, -3.195, 0.7, 0.106, 0.34);
      books(group, x + 0.23, 1, -3.187, 6);
      for (let j = 0; j < 2; j++) {
        box(group, j ? accent : ice, x - 0.878 + j * 0.549, 1.207, -3.187, 0.51, 0.415, 0.42, 0.042);
        box(group, white, x - 0.878 + j * 0.549, 1.216, -2.968, 0.237, 0.069, 0.017);
      }
    } else {
      box(group, white, x, 1.736, -3.368, 2.21, 1.298, 0.077, 0.04);
      for (let j = 0; j < 3; j++) {
        const px = x - 0.693 + j * 0.68;
        box(group, [pop, accent, deep][j], px, 2.205, -3.314, 0.481, 0.078, 0.036);
        for (let k = 0; k < [2, 3, 1][j]; k++) {
          box(group, [lemon, pale, "#f5bc99", ice][(j + 2 * k) % 4], px, 1.989 - k * 0.293, -3.309, 0.394, 0.233, 0.043, 0.016);
          box(group, ink, px - 0.025, 2.011 - k * 0.293, -3.279, 0.233, 0.021, 0.015);
        }
      }
      plant(group, x + 1.015, 1, -3.028, 0.67);
    }
  }
  clock(group, 0, 2.285, -3.27, 0.407);

  // Avatar colors depend on a stable ID, independent of a person's role.
  // Seat activity indicates a work item, never presence or time at a desk.
  function colleague(station: T.Group, variation: number) {
    const right = (variation & 1) === 1;
    const g = part(station, 0, 0, -1.03, right ? -0.126 : 0.126);
    const [hair, skin, suit] = [
      ["#49342b", "#dba773", "#bc8845"],
      ["#29222a", "#93583a", "#427a81"],
      ["#75482f", "#ecc1a2", "#25585a"],
      ["#322e35", "#a96b4a", "#007566"],
      ["#333638", "#e8ab7e", "#6b8260"],
      ["#553827", "#ebbc9a", "#6a6689"],
      ["#824730", "#ce865e", "#487592"],
      ["#594334", "#b1724e", "#96503d"],
    ][variation % 8];
    const pants = right ? "#304966" : "#334258";
    for (let j = 0; j < 5; j++) {
      const a = j * Math.PI * 0.4,
        X = Math.cos(a) * 0.402,
        Z = Math.sin(a) * 0.402;
      bar(g, ink, 0, 0.17, 0, X, 0.089, Z, 0.04);
      oval(g, black, X, 0.059, Z, 0.061, 0.058, 0.064);
    }
    cyl(g, ink, 0, 0.353, 0, 0.066, 0.349);
    box(g, deep, 0, 0.507, 0, 0.78, 0.158, 0.659, 0.073);
    box(g, deep, 0, 0.953, -0.333, 0.732, 0.811, 0.151, 0.075).rotation.x = -0.09;
    box(g, suit, 0, 0.904, 0.024, 0.608, 0.744, 0.449, 0.18);
    cyl(g, skin, 0, 1.251, 0.052, 0.125, 0.21);
    for (const side of [-1, 1]) {
      bar(g, pants, side * 0.144, 0.641, 0.039, side * 0.199, 0.618, 0.535, 0.121);
      bar(g, pants, side * 0.199, 0.618, 0.535, side * 0.212, 0.168, 0.626, 0.094);
      box(g, white, side * 0.212, 0.119, 0.69, 0.206, 0.149, 0.341, 0.067);
      const elbow = side * 0.433;
      bar(g, suit, side * 0.241, 1.141, 0.052, elbow, 0.962, 0.336, 0.109);
      oval(g, suit, side * 0.242, 1.133, 0.053, 0.123, 0.125, 0.123);
      oval(g, suit, elbow, 0.962, 0.336, 0.111, 0.115, 0.101);
      bar(g, suit, elbow, 0.963, 0.336, side * 0.269, 0.986, 0.654, 0.094);
      oval(g, skin, side * 0.22, 0.986, 0.745, 0.095, 0.077, 0.136);
    }
    const head = part(g, 0, 1.618, 0.083);
    head.scale.setScalar(0.889);
    head.rotation.x = 0.115;
    box(head, skin, 0, 0, 0, 0.728, 0.691, 0.669, 0.27);
    for (const side of [-1, 1]) {
      oval(head, skin, side * 0.349, -0.023, -0.001, 0.066, 0.103, 0.067);
      oval(head, black, side * 0.148, 0.004, 0.329, 0.029, 0.048, 0.023);
      if (right) oval(head, gold, side * 0.377, -0.123, 0.043, 0.04, 0.042, 0.045);
      if (!right) {
        add(head, new T.TorusGeometry(0.122, 0.015, 5, 14), ink, side * 0.148, 0.013, 0.344);
        bar(head, ink, side * 0.262, 0.025, 0.338, side * 0.379, 0.047, 0.003, 0.012);
      }
    }
    if (!right) bar(head, ink, -0.035, 0.04, 0.346, 0.035, 0.04, 0.346, 0.011);
    bar(head, hair, -0.046, -0.117, 0.32, 0.042, -0.119, 0.32, 0.01);
    box(head, hair, 0, 0.224, -0.032, 0.817, 0.401, 0.734, 0.19);
    if (right) {
      oval(head, hair, 0, 0.379, -0.269, 0.235, 0.234, 0.231);
      oval(head, hair, 0.23, 0.209, 0.242, 0.21, 0.139, 0.137).rotation.z = -0.67;
      oval(head, hair, -0.154, 0.266, 0.229, 0.241, 0.116, 0.149).rotation.z = 0.34;
      oval(head, hair, 0, -0.026, -0.226, 0.423, 0.389, 0.216);
      for (const side of [-1, 1]) oval(head, hair, side * 0.341, 0.1, 0.014, 0.079, 0.19, 0.186);
    } else {
      for (let j = 0; j < 7; j++) {
        const a = j * 0.897;
        oval(head, hair, Math.cos(a) * 0.252, 0.346 + 0.042 * Math.sin(a), Math.sin(a) * 0.214, 0.176, 0.125, 0.171);
      }
    }
  }
  function lamp(p: T.Group, x: number, y: number, z: number, dir: number) {
    cyl(p, ink, x, y + 0.037, z, 0.215, 0.076);
    bar(p, gold, x, y + 0.069, z, x + 0.053 * dir, y + 0.64, z, 0.032);
    bar(p, gold, x + 0.053 * dir, y + 0.64, z, x + 0.392 * dir, y + 0.839, z, 0.032);
    oval(p, ink, x + 0.053 * dir, y + 0.64, z, 0.064, 0.064, 0.064);
    const g = part(p, x + 0.436 * dir, y + 0.73, z);
    g.rotation.z = 0.56 * dir;
    cyl(g, accent, 0, 0, 0, 0.182, 0.262, 0.092);
    cyl(g, "#ffe7ae", 0, -0.132, 0, 0.146, 0.02);
  }
  function desk(g: T.Group, dir: number) {
    box(g, pale, 0, 0.024, -0.307, 3.912, 0.052, 3.157, 0.023);
    for (const i of [-1, 1]) for (const j of [-1, 1]) box(g, ink, i * 1.424, 0.435, j * 0.533, 0.102, 0.774, 0.113);
    box(g, white, dir * 1.092, 0.404, 0, 0.709, 0.706, 1.143, 0.054);
    for (let k = 0; k < 3; k++) {
      box(g, ice, dir * 1.092, 0.169 + k * 0.217, 0.582, 0.636, 0.19, 0.049, 0.023);
      box(g, ink, dir * 1.092, 0.202 + k * 0.217, 0.613, 0.215, 0.025, 0.028);
    }
    box(g, honey, 0, 0.817, 0, 3.42, 0.155, 1.477, 0.065);
    box(g, deep, -dir * 0.122, 0.91, 0, 1.535, 0.03, 1.008, 0.013);
    const laptop = part(g, -dir * 0.113, 0.933, -0.071, dir * -0.126);
    box(laptop, "#afc2cc", 0, 0.016, 0, 1.051, 0.052, 0.716, 0.024);
    box(laptop, ink, 0, 0.047, 0.064, 0.947, 0.016, 0.344);
    const display = part(laptop, 0, 0.348, 0.409);
    display.rotation.x = 0.22;
    box(display, "#b7ccd3", 0, 0, 0, 1.079, 0.683, 0.062, 0.028);
    box(display, ink, 0, 0, -0.036, 0.993, 0.602, 0.016);
    box(display, white, 0, 0, 0.04, 0.107, 0.117, 0.012, 0.005).rotation.z = 0.79;
    lamp(g, dir * 1.314, 0.893, -0.238, -dir);
    mug(g, dir * 0.91, 0.893, 0.269, dir > 0 ? white : pop);
    box(g, white, -dir * 1.152, 0.927, 0.162, 0.558, 0.061, 0.698, 0.02).rotation.y = dir * 0.12;
    box(g, accent, -dir * 1.152, 0.979, 0.162, 0.567, 0.044, 0.699, 0.017).rotation.y = dir * 0.12;
    bar(g, ink, -dir * 1.235, 1.016, -0.104, -dir * 1.17, 1.016, 0.38, 0.021);
  }
  // Each task has a physical work surface and tools drawn from its circle.
  function prop(g: T.Group, dir: number) {
    if (id === "delivery" || id === "factory" || id === "depot") {
      if (dir < 0) {
        for (let i = 0; i < 2; i++) {
          const pack = part(g, 0, 0.211 + i * 0.388, 0, i ? -0.19 : 0.04);
          if (i) pack.scale.setScalar(0.8);
          box(pack, wood, 0, 0, 0, 0.714, 0.418, 0.62, 0.027);
          box(pack, "#f6e5c4", 0, 0, 0, 0.157, 0.43, 0.635);
          box(pack, white, 0.205, 0.212, 0.113, 0.144, 0.019, 0.202);
          box(pack, deep, 0.205, 0.084, 0.315, 0.16, 0.062, 0.012);
        }
      } else {
        clock(g, 0, 0.436, 0, 0.407);
        for (const x of [-1, 1]) bar(g, gold, 0.218 * x, 0.104, 0, 0.269 * x, 0.025, 0.058, 0.041);
      }
    } else if (id === "research") {
      if (dir < 0) {
        box(g, deep, 0, 0.052, 0, 0.658, 0.104, 0.58, 0.041);
        bar(g, white, -0.245, 0.1, 0, -0.21, 0.669, 0, 0.083);
        bar(g, white, -0.21, 0.669, 0, 0.084, 0.702, 0, 0.082);
        box(g, ink, 0.03, 0.262, 0, 0.479, 0.048, 0.439, 0.02);
        bar(g, ink, 0.048, 0.399, 0, 0.241, 1.005, 0, 0.079);
        bar(g, white, 0.084, 0.494, 0, 0.2, 0.871, 0, 0.13);
        cyl(g, accent, -0.204, 0.547, 0.106, 0.076, 0.139).rotation.x = Math.PI / 2;
      } else {
        for (let j = 0; j < 3; j++) {
          const v = part(g, (j - 1) * 0.24, 0, j === 1 ? 0.116 : -0.124);
          cyl(v, [accent, coral, blue][j], 0, 0.14, 0, 0.129, 0.274, 0.074);
          cyl(v, ice, 0, 0.334, 0, 0.071, 0.119, 0.046);
          cyl(v, white, 0, 0.446, 0, 0.046, 0.173);
        }
      }
    } else if (id === "commons") {
      if (dir < 0) plant(g, 0, 0, 0, 0.99, coral);
      else {
        cyl(g, white, 0, 0.033, 0, 0.368, 0.07, 0.403);
        cyl(g, accent, 0, 0.119, 0, 0.352, 0.13);
        for (let j = 0; j < 6; j++)
          oval(g, [gold, coral, lightLeaf][j % 3], Math.cos(j) * 0.222, 0.226, Math.sin(j) * 0.222, 0.112, 0.13, 0.108);
        oval(g, lemon, 0, 0.308, 0, 0.134, 0.135, 0.115);
      }
    } else if (id === "proposals") {
      if (dir < 0) {
        box(g, pale, 0, 0.044, 0, 0.773, 0.088, 0.748, 0.026);
        for (let j = -1; j <= 1; j++) {
          box(g, white, j * 0.237, 0.261, 0, 0.234, 0.352, 0.668);
          box(g, accent, j * 0.237, 0.466, 0, 0.26, 0.047, 0.679).rotation.z = 0.39;
          box(g, deep, j * 0.237, 0.256, 0.34, 0.134, 0.212, 0.02);
        }
      } else {
        for (let i = 0; i < 3; i++)
          cyl(g, i === 1 ? white : pale, (i - 1) * 0.208, 0.107 + (i % 2) * 0.134, 0, 0.119, 0.925).rotation.x = Math.PI / 2;
      }
    } else {
      if (dir < 0) {
        for (let j = 0; j < 4; j++)
          box(g, [deep, pale, pop, white][j], 0, 0.065 + j * 0.134, 0, 0.693, 0.129, 0.622, 0.023).rotation.y = j % 2 ? 0.177 : 0;
      } else {
        box(g, white, 0, 0.026, 0, 0.631, 0.052, 0.761, 0.019);
        add(g, new T.TorusGeometry(0.222, 0.046, 6, 18), deep, -0.03, 0.117, -0.072).rotation.x = Math.PI / 2;
        bar(g, ink, 0.12, 0.121, 0.114, 0.324, 0.118, 0.437, 0.058);
      }
    }
  }
  function taskDesk(g: T.Group, dir: number) {
    for (const i of [-1, 1]) {
      box(g, white, i * 1.116, 0.47, 0, 0.193, 0.771, 1.333, 0.046);
      box(g, honey, i * 1.116, 0.18, 0, 0.212, 0.172, 1.343, 0.03);
    }
    box(g, honey, 0, 0.762, 0, 2.601, 0.198, 1.438, 0.036);
    box(g, white, 0, 0.911, 0, 3.002, 0.169, 1.631, 0.074);
    const board = part(g, 0, 1.002, 0, dir * 0.172);
    box(board, dir > 0 ? pop : deep, 0, 0.033, 0, 0.928, 0.064, 1.212, 0.026);
    box(board, white, 0, 0.079, 0.029, 0.832, 0.032, 1.063, 0.014);
    box(board, ink, 0, 0.113, -0.496, 0.389, 0.059, 0.141, 0.022);
    for (let i = 0; i < 3; i++) {
      const z = -0.221 + i * 0.222;
      box(board, i ? accent : pop, -0.276, 0.107, z, 0.093, 0.018, 0.093);
      box(board, blue, 0.069, 0.107, z, 0.429, 0.018, 0.045);
    }
    bar(g, dir < 0 ? accent : coral, -0.697 * dir, 1.045, -0.374, -0.559 * dir, 1.045, 0.318, 0.04);
    prop(part(g, dir * 0.95, 0.996, 0, -dir * 0.259), dir);
    mug(g, -dir * 1.102, 0.998, -0.342, dir > 0 ? accent : pop);
    const stool = part(g, -dir * 0.58, 0.088, 1.089);
    for (let j = 0; j < 3; j++) {
      const a = (j * Math.PI * 2) / 3,
        X = Math.cos(a),
        Z = Math.sin(a);
      bar(stool, wood, X * 0.281, 0, Z * 0.281, X * 0.172, 0.495, Z * 0.172, 0.043);
    }
    cyl(stool, honey, 0, 0.523, 0, 0.35, 0.126);
    cyl(stool, deep, 0, 0.605, 0, 0.323, 0.067);
  }
  function agent(station: T.Group, tabletop: T.Group, seat: Seat, index: number) {
    const status = seat.working ? "#6ae1bb" : seat.active ? "#ffac36" : "#5ca6ae";
    const base = part(tabletop, 0, 0, -0.223);
    box(base, pale, 0, 0.024, -0.12, 3.376, 0.052, 2.62, 0.026);
    box(base, deep, 0, 0.38, 0, 2.48, 0.71, 1.18, 0.092);
    box(base, white, 0, 0.774, 0, 2.63, 0.157, 1.27, 0.069);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) box(base, accent, side * 0.819, 0.245 + i * 0.08, 0.594, 0.344, 0.029, 0.031);
      box(base, ink, side * 0.946, 0.876, 0, 0.387, 0.079, 0.698, 0.035);
      for (let i = 0; i < 3; i++)
        box(base, i === 0 ? status : blue, side * 0.946, 0.921, 0.185 * (i - 1), 0.22, 0.016, 0.051, 0.005);
    }
    for (let j = 0; j < 3; j++) cyl(base, [ink, "#799ba5", accent][j], 0, 0.921 + 0.093 * j, 0, 0.626 - 0.052 * j, 0.089);
    const head = new T.Group();
    box(head, white, 0, 0, 0, 1.453, 0.921, 1.012, 0.231);
    box(head, ink, 0, 0, 0.424, 1.29, 0.719, 0.304, 0.131);
    for (const side of [-1, 1]) {
      cyl(head, deep, side * 0.723, 0, 0, 0.226, 0.123).rotation.z = Math.PI / 2;
      cyl(head, status, side * 0.793, 0, 0, 0.132, 0.042).rotation.z = Math.PI / 2;
      box(head, status, side * 0.231, 0.034, 0.58, 0.131, 0.253, 0.037, 0.021);
    }
    bar(head, ink, 0, 0.467, 0, 0, 0.685, 0, 0.035);
    oval(head, status, 0, 0.729, 0, 0.113, 0.104, 0.113);
    box(head, deep, 0, 0.389, -0.114, 0.794, 0.179, 0.49, 0.059);
    // Only the head moves, so keep the base with the static desk.
    const visor = bake(head, index);
    visor.position.set(0, 1.69, -0.18);
    visor.rotation.x = -0.17;
    station.add(visor);
    if (seat.working)
      animated.push((time) => {
        visor.rotation.y = 0.219 * Math.sin(time * 1.26);
        visor.rotation.x = -0.17 + 0.061 * Math.cos(time * 1.54);
      });
  }
  function handoff(station: T.Group, index: number, dir: number) {
    const letter = new T.Group();
    box(letter, deep, 0, 0, 0, 0.759, 0.539, 0.093, 0.033);
    box(letter, white, 0, 0, 0.046, 0.71, 0.487, 0.031);
    for (const side of [-1, 1]) {
      box(letter, deep, side * 0.178, 0.092, 0.071, 0.422, 0.034, 0.018).rotation.z = side * 0.642;
    }
    cyl(letter, gold, 0, -0.046, 0.088, 0.078, 0.049).rotation.x = Math.PI / 2;
    const mail = bake(letter, index);
    mail.position.set(-dir * 1.12, 1.465, 0.207);
    mail.rotation.x = -0.42;
    animated.push((time) => {
      mail.position.y = 1.46 + 0.07 * Math.sin(time * 1.91);
      mail.rotation.z = 0.048 * Math.cos(time * 1.91);
    });
    station.add(mail);
  }
  function meetingTable(z: number) {
    const table = part(group, 0, 0, z);
    box(table, deep, 0, 0.032, 0, 6.01, 0.051, 2.419, 0.023);
    box(table, pale, 0, 0.064, 0, 5.938, 0.021, 2.341, 0.009);
    for (let i = -1; i <= 1; i += 2) box(table, darkWood, i * 1.742, 0.449, 0, 0.233, 0.783, 1.229);
    box(table, honey, 0, 0.84, 0, 5.172, 0.164, 1.37, 0.079);
    plant(table, 0, 0.925, 0, 0.759, white);
    for (const side of [-1, 1]) {
      mug(table, side * 1.827, 0.918, 0, white);
      box(table, white, side * 0.924, 0.946, 0.059, 0.52, 0.032, 0.671, 0.008).rotation.y = 0.191 * side;
      box(table, accent, side * 0.924, 0.982, 0.059, 0.519, 0.051, 0.685, 0.005).rotation.y = 0.191 * side;
    }
  }

  const sorted = seats
    .map((seat, index) => ({ seat, index }))
    .sort((a, b) => Number(a.seat.kind === "task") - Number(b.seat.kind === "task"));
  const people = sorted.filter((item) => item.seat.kind !== "task").length;
  const split = Math.max(sorted.length - 3, Math.min(3, people));
  const rows = [sorted.slice(0, split), sorted.slice(split)];
  const empty = rows.findIndex((row) => row.length === 0);
  if (empty !== -1) meetingTable(seats.length === 0 ? 0 : empty === 0 ? -1.667 : 1.913);
  rows.forEach((row, rowIndex) => {
    const front = rowIndex === 1;
    const scale = row.length === 3 ? 0.852 : 1;
    if (row.length < 3) {
      for (const side of [-1, 1]) plant(group, side * 5.028, 0, front ? 1.914 : -1.906, front ? 1.227 : 1.562, white);
    }
    row.forEach(({ seat, index }, slot) => {
      const x = (slot - (row.length - 1) / 2) * (row.length === 3 ? 3.65 : 5.42);
      const z = front ? 2.018 : -0.891;
      const dir = x > 0 ? 1 : -1;
      const station = new T.Group();
      station.position.set(x, 0, z);
      station.scale.setScalar(scale);
      const tabletop = new T.Group();
      if (seat.kind === "task") {
        box(tabletop, seat.active ? accent : pale, 0, 0.036, 0.099, 3.686, 0.072, 2.946, 0.031);
        box(tabletop, seat.active ? pale : ice, 0, 0.075, 0.099, 3.557, 0.011, 2.813, 0.005);
        taskDesk(tabletop, dir);
      } else if (seat.kind === "person") {
        desk(tabletop, dir);
        colleague(tabletop, seed(seat.id));
      } else agent(station, tabletop, seat, index);
      if (seat.active && seat.kind !== "agent") {
        box(tabletop, deep, 0, 0.828, 0.78, 1.03, 0.175, 0.052, 0.023);
        box(tabletop, gold, 0, 0.828, 0.815, 0.893, 0.081, 0.024);
      }
      if (seat.handoff) handoff(station, index, dir);
      station.add(bake(tabletop, index));
      room.add(station);
      anchors[index] = new T.Vector3(x, front ? 0.22 : 2.83 * scale, z + (front ? 1.413 : -0.817) * scale);
    });
  });
  room.add(bake(group));
  let time = 0;
  return model(room, anchors, (dt) => {
    time += Math.min(0.1, Math.max(0, dt));
    for (const update of animated) update(time);
  });
}
