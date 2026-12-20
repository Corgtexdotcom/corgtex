import * as T from "three";
import { makeLandmark } from "../campus/buildings";
import { bake, buildingType, seed, type Building, type Site } from "../campus/scene";

type Plot = Site & { x: number; z: number };
type Kit = ReturnType<typeof kit>;

const cream = 0xfff1d5, steel = 0x375462, ochre = 0xf2a441, cedar = 0xb96d37, wood = 0x774832;
const sides = [-1, 1];
const cube = new T.BoxGeometry();
const crown = new T.IcosahedronGeometry(1);
const round = new T.CylinderGeometry(1, 1, 1, 12);
const cone = new T.ConeGeometry(1, 1, 8);

// Plot coordinates start at the paved surface. Bake the entire parcel,
// including its approaches, so small or recessed buildings are easy to pick.
function kit() {
  const root = new T.Group();
  const colors = new Map<number, T.MeshLambertMaterial>();
  function part(geo: T.BufferGeometry, c: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    if (!colors.has(c)) colors.set(c, new T.MeshLambertMaterial({ color: c }));
    const item = new T.Mesh(geo, colors.get(c));
    item.position.set(x, y, z);
    item.scale.set(w, h, d);
    root.add(item);
    return item;
  }
  function box(c: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    return part(cube, c, x, y, z, w, h, d);
  }
  function drum(c: number, x: number, y: number, z: number, r: number, h: number) {
    return part(round, c, x, y, z, r, h, r);
  }
  function landmark(kind: Building, z = -0.24) {
    const model = makeLandmark(kind);
    model.position.z = z;
    root.add(model);
    return model;
  }
  function tree(x: number, z: number, size: number, pine = false) {
    box(wood, x, 0.36 * size, z, 0.12, 0.72 * size, 0.12);
    if (pine) {
      [0x255e4e, 0x377860, 0x46886c].forEach((color, i) => {
        const r = (0.54 - 0.09 * i) * size;
        part(cone, color, x, (0.88 + 0.43 * i) * size, z, r, 1.18 * size, r).rotation.y = i * 0.27;
      });
    } else {
      part(crown, 0x508751, x, size, z, 0.62 * size, 0.7 * size, 0.62 * size);
      part(crown, 0x84ac54, x - 0.08, 1.4 * size, z + 0.06, 0.52 * size, 0.54 * size, 0.52 * size);
    }
  }
  return { root, part, box, drum, landmark, tree };
}

function plaza({ box, tree, part }: Kit, variant: number) {
  const side = variant % 2 ? 1 : -1;
  box(0xe2d5b9, 0, -0.04, 0, 5.33, 0.08, 4.22);
  // A paved entrance at the street and a rear path onto the hillside trail.
  for (const s of sides) {
    box(0xe2d5b9, 0, -0.041, s * 2.47, 1.52, 0.078, 0.74);
    box(0xbdb189, 2.75 * s, -0.012, -0.23, 0.85, 0.136, 3.95);
    box(0x92ae69, 2.75 * s, 0.058, -0.23, 0.74, 0.05, 3.81);
    tree(2.77 * s, -1.6, s === side ? 1 : 0.78, variant % 3 === 0);
    tree(2.76 * s, -0.34, s === side ? 0.72 : 0.9, variant % 3 === 2);
    // Trees behind the façade, flowering planters in the foreground.
    for (let i = 0; i < 4; i++) {
      const z = 0.43 + i * 0.31;
      part(crown, i % 2 ? 0x4e8956 : 0x649b69, s * 2.73, 0.28, z, 0.38, 0.34, 0.35);
      if (variant % 3) part(crown, variant % 3 === 1 ? 0xffaa72 : cream, s * 2.66, 0.56, z, 0.09, 0.09, 0.09);
    }
  }
  // A small timber bench on one side of the entrance.
  for (const s of sides) box(steel, side * 1.67 + s * 0.39, 0.11, 1.86, 0.08, 0.22, 0.29);
  box(cedar, side * 1.67, 0.24, 1.86, 1.14, 0.07, 0.32);
  box(wood, side * 1.67, 0.39, 1.72, 1.14, 0.24, 0.06);
}

// Repeated glazed floors let a customer and a district share a visual
// language, with independent footprints and terraces at different heights.
function wing({ box }: Kit, x: number, z: number, w: number, d: number, floors: number, color: number) {
  const h = 0.84 * floors;
  box(color, x, h / 2, z, w, h, d);
  for (let i = 0; i < floors; i++) {
    const y = 0.84 * i;
    box(i % 2 ? 0x497686 : 0x386072, x, y + 0.43, z, w + 0.03, 0.58, d + 0.03);
    box(cream, x, y + 0.82, z, w + 0.15, 0.105, d + 0.15);
  }
  for (const s of sides) {
    for (let j = 0; j <= 4; j++) {
      box(color, x + (j - 2) * (w - 0.13) / 4, h / 2, z + s * d / 2, 0.13, h, 0.115);
    }
    box(cream, x + s * w / 2, h / 2, z, 0.09, h, 0.08);
  }
  box(0x84958f, x, h + 0.075, z, w - 0.16, 0.06, d - 0.16);
  box(cream, x, h + 0.18, z - 0.22, w * 0.45, 0.22, d * 0.42);
  box(steel, x, h + 0.3, z - 0.22, w * 0.35, 0.045, d * 0.35);
}

function hotel(k: Kit) {
  const { box, part, drum } = k;
  wing(k, -0.75, -0.46, 2.55, 2.35, 4, 0xcf724e);
  wing(k, 1.3, -0.7, 1.51, 1.88, 3, 0xe4a463);
  // Covered arrival and two café tables.
  box(0x275062, -0.58, 0.4, 0.79, 0.75, 0.8, 0.11);
  box(ochre, -0.58, 0.4, 0.85, 0.036, 0.8, 0.027);
  for (const s of sides) {
    box(steel, -0.58 + s * 0.61, 0.44, 1.29, 0.06, 0.88, 0.06);
    box(cream, -0.58 + s * 0.37, 0.4, 0.81, 0.08, 0.8, 0.06);
    const x = 1.36 + s * 0.48;
    drum(steel, x, 0.49, 1.15, 0.032, 0.98);
    drum(cedar, x, 0.36, 1.15, 0.25, 0.07);
    part(cone, s > 0 ? 0xe88054 : cream, x, 1.015, 1.15, 0.45, 0.28, 0.45);
  }
  box(0x1d786c, -0.58, 0.94, 1.06, 1.51, 0.14, 0.85);
  box(ochre, -0.58, 0.93, 1.49, 1.51, 0.05, 0.03);
}

function cargo({ box }: Kit, x: number, z: number, layers: number) {
  box(wood, x, 0.054, z, 0.68, 0.108, 0.69);
  for (let i = 0; i < layers; i++) {
    const y = 0.34 + i * 0.49;
    box(i % 2 ? 0xc68846 : 0xe3a658, x, y, z, 0.62, 0.47, 0.63);
    box(0xf0cf93, x, y, z, 0.13, 0.48, 0.64);
    box(cream, x - 0.17, y + 0.08, z + 0.32, 0.14, 0.1, 0.014);
  }
}

function yard({ box, drum }: Kit, bay: number) {
  box(0xb8b4a4, 0, -0.04, 0, 6.43, 0.08, 4.74);
  box(0xc3bda8, 0, -0.041, 2.6, 4.66, 0.078, 0.48);
  box(0xc3bda8, 0, -0.041, -2.6, 2.03, 0.078, 0.48);
  for (const s of sides) {
    box(cream, bay + s * 0.83, 0.01, 1.98, 0.058, 0.018, 0.7);
    const x = bay + s * 1.01;
    drum(ochre, x, 0.23, 1.7, 0.065, 0.46);
    drum(steel, x, 0.33, 1.7, 0.067, 0.1);
    box(0xcfc6ac, s * 3.16, 0.05, -0.18, 0.13, 0.16, 4.38);
  }
  box(0x918f85, bay, 0.083, 1.7, 1.43, 0.062, 0.95).rotation.x = 0.18;
  for (let i = 0; i < 5; i++) {
    box(ochre, bay - 0.52 + i * 0.26, 0.014, 2.27, 0.094, 0.02, 0.2).rotation.y = 0.55;
  }
}

// Both streets are reachable from either camera direction. Keep a glazed
// service entrance visible when the loading yard faces away from the viewer.
function serviceDoor({ box }: Kit, z: number, tint: number) {
  for (const s of sides) {
    box(tint, 1.21 * s, 1.24, z, 1.31, 0.73, 0.06);
    box(0x497381, 1.21 * s, 1.24, z - 0.03, 1.17, 0.59, 0.06);
    box(tint, 1.21 * s, 1.24, z - 0.08, 0.055, 0.59, 0.055);
  }
  box(tint, 0, 0.61, z, 0.84, 1.22, 0.16);
  box(0x284754, 0, 0.61, z - 0.07, 0.7, 1.1, 0.1);
  box(0x598494, 0, 0.84, z - 0.12, 0.51, 0.43, 0.05);
  box(ochre, 0, 1.27, z - 0.15, 1.14, 0.09, 0.46);
}

function production(k: Kit) {
  const { box, drum, landmark } = k;
  yard(k, -1.13);
  landmark("factory", -0.35).scale.set(1.08, 1.13, 1.06);
  serviceDoor(k, -2.01, cream);
  // Heat recovery riser and overhead service pipe, above the roof vents.
  const x = -1.79;
  drum(steel, x, 1.8, -1.97, 0.27, 3.6);
  for (let i = 0; i < 5; i++) drum(i % 2 ? cream : 0xc9583c, x, 3.12 + 0.25 * i, -1.97, 0.23, 0.255);
  drum(steel, x, 4.29, -1.97, 0.27, 0.09);
  drum(ochre, 0.67, 3, -1.84, 0.108, 1.02);
  drum(ochre, -0.56, 3.51, -1.84, 0.108, 2.64).rotation.z = Math.PI / 2;
  for (const s of sides) drum(steel, -0.56 + s * 0.89, 3.51, -1.84, 0.14, 0.08).rotation.z = Math.PI / 2;
  box(0xe29443, 0, 1.95, 1.12, 4.38, 0.22, 0.46);
  for (const z of [-1.39, -0.59]) {
    drum(0xeae6cd, 2.75, 1.07, z, 0.34, 2.14);
    for (const h of [0.26, 1.62, 2.13]) drum(0x74928e, 2.75, h, z, 0.36, 0.09);
  }
  cargo(k, 2.7, 0.94, 2);
  cargo(k, 2.7, 1.71, 1);
  cargo(k, 1.95, 1.79, 1);
}

function timberMill(k: Kit) {
  const { box, drum, tree } = k;
  yard(k, -0.74);
  box(wood, 0, 0.091, -0.18, 4.19, 0.182, 2.92);
  // Open-sided cutting shed. Clear gaps between trusses reveal stacked boards.
  for (const s of sides) {
    tree(2.7 * s, -1.59, 1.1, true);
    for (const z of [-1.68, 0.89]) {
      box(wood, s * 2.01, 1.07, z, 0.17, 2.14, 0.17);
      box(cedar, s * 0.56, 1.27, z, 0.14, 2.54, 0.14);
    }
    box(0x8a4834, s * 1.14, 2.4, -0.42, 2.42, 0.15, 3.16).rotation.z = -s * 0.32;
    for (let i = 0; i <= 8; i++) {
      box(0xd5774e, s * 1.14, 2.48, -1.94 + i * 0.38, 2.42, 0.075, 0.065).rotation.z = -s * 0.32;
    }
    for (let j = 0; j < 6; j++) {
      box(j % 2 ? 0xbd773e : 0xe6a763, s * 1.29, 0.3 + j * 0.235, -0.28, 1.2, 0.235, 2.06);
    }
  }
  box(wood, 0, 2.87, -0.42, 0.15, 0.14, 3.21);
  box(wood, 0, 1.94, 0.91, 4.31, 0.2, 0.19);
  box(0x965a35, 0, 1.06, -1.63, 4.01, 2.12, 0.18);
  serviceDoor(k, -1.73, 0xe2a268);
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3 - j; i++) {
      const y = 0.17 + j * 0.294, z = 1.47 + 0.34 * i + j * 0.17;
      drum(wood, 1.85, y, z, 0.17, 2.13).rotation.z = Math.PI / 2;
      for (const s of sides) drum(0xe4ae6c, 1.85 + 1.067 * s, y, z, 0.139, 0.02).rotation.z = Math.PI / 2;
    }
  }
}

function warehouse(k: Kit, supplier: boolean) {
  const { box, landmark, tree } = k;
  yard(k, -0.72);
  landmark("depot");
  serviceDoor(k, -1.72, steel);
  cargo(k, 2.55, 1.65, 1);
  cargo(k, 2.55, 0.89, 2);
  cargo(k, 1.78, 1.65, 1);
  if (supplier) {
    // Corrugated shipping container along the loading yard.
    box(0xbf653b, -2.68, 0.46, -0.25, 0.77, 0.92, 2.58);
    for (let i = 0; i < 12; i++) {
      box(0xe08c56, -2.68, 0.49, -1.43 + i * 0.21, 0.8, 0.91, 0.06);
    }
    for (const s of sides) box(cream, -2.68 + s * 0.15, 0.46, 1.07, 0.04, 0.8, 0.04);
  } else {
    tree(-2.7, -1.51, 0.95, true);
    tree(-2.69, -0.42, 0.68, true);
  }
}

export function createPlot(site: Plot, index: number): T.Group {
  const k = kit();
  const { root, landmark } = k;
  // Office is the map's general circle kind. Keep the same landmark that
  // the campus chose from the circle's name, including its stable fallback.
  const building = buildingType(site.kind === "office" ? { ...site, kind: "" } : site);
  const type = site.kind === "office" ? building : site.kind;
  if (type === "factory") {
    production(k);
  } else if (type === "supplier" && /mill|wood|timber|lumber/i.test(site.name)) {
    timberMill(k);
  } else if (type === "supplier" || type === "depot") {
    warehouse(k, type === "supplier");
  } else {
    plaza(k, seed(site.id));
    if (type === "district") {
      wing(k, -1.13, -0.34, 1.77, 2.44, 3, 0xa9bdbc);
      wing(k, 1.12, -0.93, 1.64, 1.62, 4, 0xda9958);
      wing(k, 1.13, 0.98, 1.74, 1.07, 2, 0xa9bdbc);
    } else if (type === "customer") {
      hotel(k);
    } else {
      landmark(type === "service" ? "proposals" : building);
    }
  }
  const plot = new T.Group();
  root.position.y = 0.08;
  plot.add(bake(root, index));
  plot.position.set(site.x, 0, site.z);
  return plot;
}
