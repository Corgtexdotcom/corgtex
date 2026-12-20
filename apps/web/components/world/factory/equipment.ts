import { Group, type Mesh } from "three";
import { type Model, type Part, alloy, blue, boxOfParts, coral, deep, gold, green, honey, ink, jade, paper, rubber, steel, teal, white, yellow } from "./model";
import { trackZ } from "./floor";

function cabinet(p: Part, x: number, z: number, height: number) {
  p.at(x, 0.027, z, 0, () => {
    p.box(ink, 0, 0.091, 0, 1.213, 0.182, 0.91);
    p.box(white, 0, height / 2 + 0.11, 0, 1.287, height, 0.967, 0, 0, 0, 0.044);
    p.box(teal, 0, height + 0.134, 0, 1.331, 0.094, 1.025);
    for (const side of [-1, 1]) {
      p.box(0xdce0d7, side * 0.304, height * 0.49 + 0.088, 0.493, 0.551, height * 0.871, 0.041);
      p.box(ink, side * 0.084, height * 0.52 + 0.083, 0.542, 0.046, 0.29, 0.058);
      for (let i = 0; i < 4; i++) {
        p.box(steel, side * 0.285, height * 0.291 + i * 0.065, 0.516, 0.305, 0.022, 0.015);
      }
    }
  });
}

function consolePanel(p: Part, x: number, z: number, yaw: number) {
  p.at(x, 0.019, z, yaw, () => {
    p.box(ink, 0, 0.141, 0, 0.702, 0.204, 0.712);
    p.box(steel, 0, 0.835, 0, 0.291, 1.451, 0.294);
    p.box(white, 0, 1.592, 0, 1.059, 0.89, 0.381, 0, 0, -0.228, 0.049);
    p.box(rubber, 0, 1.647, 0.162, 0.936, 0.515, 0.125, 0, 0, -0.228);
    p.box(blue, 0, 1.656, 0.207, 0.813, 0.435, 0.061, 0, 0, -0.228);
    p.box(green, 0, 1.672, 0.243, 0.64, 0.039, 0.052);
    for (const i of [-1, 0, 1]) p.bar(i === -1 ? coral : deep, [i * 0.31, 1.275, 0.15], [i * 0.31, 1.275, 0.342], 0.066);
  });
}

function compression(p: Part, x: number) {
  p.post(deep, x, 0.257, -4.078, 0.544, 0.439, 18);
  p.post(teal, x, 1.369, -4.078, 0.574, 2.171, 18);
  p.oval(jade, x, 2.411, -4.069, 0.575, 0.267, 0.575);
  p.post(ink, x, 2.719, -4.078, 0.104, 0.209);
  for (const y of [0.629, 2.063]) p.post(alloy, x, y, -4.078, 0.591, 0.075, 18);
  p.bar(steel, [x, 2.621, -4.072], [x, 3.118, -4.072], 0.088);
  p.bar(steel, [x, 3.114, -4.072], [x, 3.114, -5.34], 0.09);
  p.oval(steel, x, 3.107, -4.072, 0.09, 0.09, 0.09);
  p.bar(ink, [x, 1.616, -3.547], [x, 1.616, -3.432], 0.227, 16);
  p.bar(paper, [x, 1.616, -3.435], [x, 1.616, -3.413], 0.179, 16);
  p.box(coral, x + 0.044, 1.631, -3.394, 0.166, 0.034, 0.032, 0, 0.745);
}

function hinge(p: Part, x: number, y: number, radius: number) {
  p.bar(ink, [x, y, -0.363], [x, y, 0.363], radius, 16);
  p.bar(yellow, [x, y, -0.388], [x, y, 0.388], radius * 0.861, 16);
  p.bar(rubber, [x, y, -0.411], [x, y, 0.411], radius * 0.684, 16);
  p.bar(steel, [x, y, -0.429], [x, y, 0.429], radius * 0.37);
}

function buildArm(model: Model) {
  const shoulder = model.part();
  shoulder.post(gold, 0, -0.185, 0, 0.508, 0.346, 16);
  shoulder.box(gold, -0.381, 0.906, 0, 0.587, 2.061, 0.552, 0, 0.391, 0, 0.102);
  shoulder.bar(ink, [-0.385, -0.025, 0], [-1.02, 1.39, 0], 0.127);
  shoulder.bar(alloy, [-0.601, 0.531, 0], [-1.162, 1.789, 0], 0.071);
  shoulder.box(gold, -0.949, 1.811, 0, 0.549, 0.183, 0.287);
  shoulder.box(ink, -0.329, 0.874, 0.283, 0.248, 0.679, 0.061, 0, 0.382);
  shoulder.box(white, -0.397, 1.038, 0.324, 0.179, 0.161, 0.028, 0, 0.382);
  hinge(shoulder, 0, 0, 0.431);
  hinge(shoulder, -0.78, 1.92, 0.443);
  const lower = shoulder.bake();
  const forearm = model.part();
  forearm.box(gold, 1.311, 0, 0, 2.675, 0.468, 0.526, 0, 0, 0, 0.096);
  forearm.box(yellow, 1.416, 0.221, 0, 1.962, 0.131, 0.447);
  for (let k = 0; k < 4; k++) forearm.box(ink, 0.538 + k * 0.144, 0, 0.271, 0.065, 0.238, 0.033, 0, 0.277);
  forearm.bar(ink, [0.361, 0.338, 0], [0.811, 0.532, 0], 0.064);
  forearm.bar(ink, [0.807, 0.532, 0], [1.873, 0.492, 0], 0.064);
  forearm.bar(ink, [1.861, 0.492, 0], [2.399, 0.198, 0], 0.064);
  hinge(forearm, 2.638, 0, 0.317);
  const upper = forearm.bake();
  upper.position.set(-0.78, 1.92, 0);
  lower.add(upper);
  const tool = model.part();
  tool.post(gold, 0, -0.34, 0, 0.229, 0.331);
  tool.post(ink, 0, -0.557, 0, 0.189, 0.153);
  tool.post(alloy, 0, -0.661, 0, 0.092, 0.118);
  tool.box(ink, 0, -0.756, 0, 0.53, 0.104, 0.201);
  for (const s of [-1, 1]) tool.box(steel, s * 0.243, -0.851, 0, 0.06, 0.215, 0.132);
  const gripper = tool.bake();
  gripper.position.x = 2.638;
  upper.add(gripper);
  const base = new Group();
  base.position.set(-0.592, 1.29, -1.297);
  base.add(lower);
  const set = (progress: number) => {
    base.rotation.y = -0.248 - 0.998 * progress;
    upper.rotation.z = 0.165 - 0.291 * progress;
    gripper.rotation.z = -upper.rotation.z;
  };
  set(0.48);
  return { base, set };
}

export type Machine = { base: Group | Mesh; set: (progress: number) => void };

export function assembly(p: Part): Machine {
  cabinet(p, -1.523, -4.2, 2.387);
  compression(p, 0.122);
  compression(p, 1.637);
  p.box(gold, -0.592, 0.106, -1.297, 1.643, 0.162, 1.536);
  p.post(deep, -0.592, 0.346, -1.297, 0.722, 0.469, 16);
  p.post(steel, -0.592, 0.598, -1.297, 0.636, 0.067, 16);
  p.post(ink, -0.592, 0.799, -1.297, 0.527, 0.338, 16);
  consolePanel(p, 1.699, -1.146, -0.407);
  return buildArm(p.model);
}

export function quality(p: Part): Machine {
  cabinet(p, -1.541, -4.104, 1.99);
  cabinet(p, 1.547, -4.104, 1.99);
  p.box(ink, 0, 1.872, -3.26, 3.849, 1.921, 0.24, 0, 0, 0, 0.059);
  p.box(deep, 0, 1.906, -3.125, 3.591, 1.688, 0.043);
  // Schematic grid and inspection trace, independent of individual lot quantities.
  for (let i = 0; i < 4; i++) p.box(teal, 0, 1.33 + 0.378 * i, -3.099, 3.136, 0.025, 0.038);
  for (let i = 0; i < 6; i++) p.box(teal, -1.479 + 0.59 * i, 1.921, -3.096, 0.019, 1.298, 0.025);
  const values = [0, 0, 0.087, -0.254, 0.494, -0.283, 0.34, 0, 0, 0];
  for (let i = 1; i < values.length; i++) {
    p.bar(green, [-1.388 + (i - 1) * 0.307, 1.891 + values[i - 1], -3.052],
      [-1.388 + i * 0.307, 1.891 + values[i], -3.052], 0.035, 6);
  }
  consolePanel(p, -1.81, -1.314, 0.324);
  for (const s of [-1, 1]) {
    const z = trackZ + s * 0.937;
    p.box(deep, 0, 0.165, z, 1.174, 0.245, 0.409);
    p.box(0x3d747b, 0, 1.302, z, 0.919, 2.192, 0.256);
    p.box(white, 0, 1.399, z, 0.717, 2.278, 0.302);
    p.box(ink, 0, 1.677, z + s * 0.171, 0.472, 0.456, 0.072);
    p.box(blue, 0, 1.677, z + s * 0.213, 0.339, 0.29, 0.03);
  }
  p.box(teal, 0, 2.515, trackZ, 1.121, 0.371, 2.228, 0, 0, 0, 0.073);
  p.box(deep, 0, 2.726, trackZ, 0.913, 0.093, 2.078);
  p.box(white, 0, 2.821, trackZ, 0.518, 0.134, 0.773, 0, 0, 0, 0.046);
  for (const s of [-1, 1]) p.box(ink, s * 0.397, 2.279, trackZ, 0.147, 0.129, 1.395);
  const sensor = p.model.part();
  sensor.box(green, 0, 2.168, trackZ, 0.084, 0.067, 1.339);
  const base = sensor.bake();
  return { base, set: t => { base.position.x = 0.705 * (t - 0.5); } };
}

export function packing(p: Part): Machine {
  cabinet(p, 1.607, -4.122, 2.059);
  p.box(steel, -0.76, 0.68, -3.878, 2.603, 1.302, 1.408);
  p.box(white, -0.76, 1.341, -3.878, 2.742, 0.149, 1.508);
  for (let i = 0; i < 3; i++) boxOfParts(p, -1.515 + i * 0.814, 1.421, -3.918, 0.784, honey);
  p.box(deep, 0, 1.517, -1.381, 2.606, 2.993, 1.927, 0, 0, 0, 0.106);
  p.box(teal, 0, 1.519, -1.234, 2.491, 2.919, 1.891, 0, 0, 0, 0.093);
  p.box(white, 0, 2.719, -1.184, 2.289, 0.484, 1.899);
  p.box(ink, 0, 2.421, -0.562, 1.844, 0.309, 1.169);
  for (const s of [-1, 1]) {
    p.bar(ink, [s * 0.575, 3.046, -1.275], [s * 0.575, 3.046, -0.543], 0.136);
    p.bar(paper, [s * 0.575, 3.052, -0.977], [s * 0.575, 3.052, -0.612], 0.468, 18);
    p.bar(gold, [s * 0.575, 3.052, -0.671], [s * 0.575, 3.052, -0.57], 0.426, 18);
    p.bar(ink, [s * 0.575, 3.052, -0.694], [s * 0.575, 3.052, -0.511], 0.153);
  }
  consolePanel(p, 1.877, -0.96, -0.494);
  p.box(steel, 0, 2.503, 0.548, 0.407, 0.298, 1.323);
  const plunger = p.model.part();
  plunger.post(ink, 0, 2.453, trackZ, 0.114, 0.697);
  plunger.box(yellow, 0, 2.097, trackZ, 1.008, 0.183, 1.052, 0, 0, 0, 0.048);
  const base = plunger.bake();
  return { base, set: t => { base.position.y = -0.168 * t; } };
}
