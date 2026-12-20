import { type Part, alloy, boxOfParts, coral, deep, gold, honey, ink, jade, kraft, paper, rubber, steel, teal, white, yellow } from "./model";

function wheel(p: Part, x: number, y: number, z: number, r: number) {
  const side = Math.sign(x);
  for (const [depth, radius, shade] of [[0.47, 1, rubber], [0.51, 0.63, alloy], [0.55, 0.34, ink], [0.59, 0.15, steel]]) {
    p.bar(shade, [x - side * r * 0.44, y, z], [x + side * depth * r, y, z], radius * r, 16);
  }
}

// A pallet-bed lorry at intake and an enclosed van at dispatch.
export function truck(p: Part, outbound: boolean) {
  const paint = outbound ? white : teal;
  const glazing = 0x2c505b;
  for (const s of [-1, 1]) {
    for (const z of [-1.17, 1.27]) wheel(p, s * 0.765, 0.332, z, 0.334);
  }
  p.box(ink, 0, 0.438, 0, 1.32, 0.23, 3.89);
  p.box(steel, 0, 0.598, -0.60, 1.84, 0.14, 2.65);
  p.box(paint, 0, 0.927, 1.281, 1.795, 0.527, 1.33, 0, 0, 0, 0.092);
  p.box(paint, 0, 1.492, 1.081, 1.79, 0.91, 1.065, 0, 0, 0, 0.102);
  p.box(glazing, 0, 1.514, 1.698, 1.63, 0.779, 0.144, 0, 0, -0.38);
  p.box(paint, 0, 1.953, 1.098, 1.813, 0.131, 1.113, 0, 0, 0, 0.054);
  p.box(ink, 0, 0.527, 1.895, 1.844, 0.237, 0.214, 0, 0, 0, 0.052);
  p.box(ink, 0, 0.82, 1.947, 0.854, 0.247, 0.04);
  for (const y of [0.742, 0.82, 0.898]) p.box(steel, 0, y, 1.97, 0.785, 0.024, 0.019);
  p.box(yellow, 0, 0.515, 2.008, 0.423, 0.111, 0.021);
  for (const s of [-1, 1]) {
    p.box(paint, s * 0.828, 1.515, 1.694, 0.095, 0.898, 0.156, 0, 0, -0.38);
    p.box(glazing, s * 0.896, 1.52, 1.101, 0.023, 0.604, 0.811);
    p.box(rubber, s * 0.907, 1.064, 0.848, 0.022, 0.057, 0.179);
    p.box(ink, s * 0.962, 1.34, 1.472, 0.224, 0.043, 0.049);
    p.box(ink, s * 1.07, 1.409, 1.456, 0.104, 0.252, 0.095);
    p.box(paper, s * 0.67, 0.886, 1.942, 0.285, 0.16, 0.054);
    p.box(gold, s * 0.672, 0.756, 1.94, 0.262, 0.063, 0.049);
    p.box(gold, s * 0.44, 2.04, 1.489, 0.194, 0.062, 0.111);
    p.box(coral, s * 0.671, 0.587, -1.936, 0.29, 0.098, 0.037);
  }
  if (outbound) {
    p.box(white, 0, 1.459, -0.721, 1.856, 1.644, 2.402, 0, 0, 0, 0.075);
    for (const s of [-1, 1]) {
      p.box(teal, s * 0.931, 1.053, -0.718, 0.024, 0.41, 2.344);
      p.box(gold, s * 0.934, 1.292, -0.718, 0.025, 0.067, 2.344);
      p.box(teal, s * 0.455, 1.401, -1.927, 0.857, 1.307, 0.028);
      p.box(steel, s * 0.127, 1.413, -1.971, 0.038, 1.284, 0.045);
    }
    for (let k = -2; k <= 2; k++) p.box(0xd8ded6, k * 0.317, 2.287, -0.714, 0.088, 0.027, 1.983);
    return;
  }
  for (const s of [-1, 1]) {
    p.box(teal, s * 0.915, 0.797, -0.719, 0.063, 0.295, 2.436);
    for (let i = 0; i < 3; i++) {
      const z = -1.461 + i * 0.767;
      boxOfParts(p, s * 0.406, 0.679, z, 0.772, honey);
      if (i !== 1 || s === -1) boxOfParts(p, s * 0.406, 1.271, z, 0.748, kraft);
      p.box(alloy, s * 0.958, 0.784, z, 0.035, 0.285, 0.065);
    }
  }
  for (const z of [-1.64, 0.213]) {
    p.box(deep, 0, 1.858, z, 1.612, 0.025, 0.064);
    for (const s of [-1, 1]) p.box(deep, s * 0.802, 1.387, z, 0.028, 0.965, 0.065);
  }
}

// Standing worker, with work boots, coveralls, reflective vest and a tablet.
export function operator(p: Part, x: number, z: number, yaw: number, variant: number) {
  const vest = [gold, jade, 0xeb7142][variant % 3];
  const skin = [0xc78455, 0xedb47f, 0x814a31, 0xc67945][variant % 4];
  const cap = variant % 2 ? white : yellow;
  p.at(x, 0, z, yaw, () => {
    for (const s of [-1, 1]) {
      p.box(rubber, s * 0.12, 0.072, s * 0.036 + 0.043, 0.183, 0.144, 0.319, 0, 0, 0, 0.038);
      p.bar(deep, [s * 0.111, 0.77, 0], [s * 0.122, 0.117, s * 0.036], 0.102);
    }
    p.box(ink, 0, 0.758, 0, 0.429, 0.218, 0.32, 0, 0, 0, 0.058);
    p.box(vest, 0, 1.013, 0, 0.487, 0.474, 0.368, 0, 0, 0, 0.047);
    p.box(white, 0, 0.901, 0, 0.496, 0.059, 0.381);
    p.box(deep, 0, 1.079, 0.184, 0.092, 0.336, 0.025);
    for (const s of [-1, 1]) {
      for (const d of [-1, 1]) p.box(white, s * 0.133, 1.077, d * 0.181, 0.047, 0.302, 0.019);
      p.bar(ink, [s * 0.235, 1.157, 0.018], [s * 0.284, 0.889, 0.107], 0.074);
      p.bar(ink, [s * 0.284, 0.889, 0.107], [s * 0.184, 1.055, 0.342], 0.067);
      p.oval(skin, s * 0.18, 1.045, 0.346, 0.076, 0.075, 0.066);
    }
    p.box(ink, 0, 1.16, 0.419, 0.393, 0.302, 0.033, 0, 0, 0.65);
    p.box(blueScreen, 0, 1.174, 0.405, 0.34, 0.26, 0.022, 0, 0, 0.65);
    p.post(skin, 0, 1.282, 0, 0.077, 0.12);
    p.oval(skin, 0, 1.465, 0.02, 0.185, 0.23, 0.19);
    p.oval(ink, 0, 1.513, -0.063, 0.193, 0.186, 0.154);
    p.box(ink, 0, 1.472, 0.186, 0.287, 0.066, 0.044);
    p.oval(cap, 0, 1.611, 0, 0.222, 0.159, 0.216);
    p.post(cap, 0, 1.593, 0.027, 0.245, 0.036, 15);
    p.box(cap, 0, 1.742, 0.006, 0.07, 0.066, 0.247, 0, 0, 0, 0.025);
  });
}

const blueScreen = 0x78c4d1;

export function forklift(p: Part) {
  for (const side of [-1, 1]) {
    wheel(p, side * 0.543, 0.235, 0.47, 0.237);
    wheel(p, side * 0.543, 0.196, -0.635, 0.194);
    p.box(ink, side * 0.347, 0.21, 1.267, 0.124, 0.086, 1.265);
    p.box(ink, side * 0.421, 1.081, 0.808, 0.118, 2.103, 0.134);
    p.box(steel, side * 0.33, 1.089, 0.797, 0.06, 1.993, 0.077);
    for (const z of [-0.59, 0.56]) p.box(ink, side * 0.482, 1.324, z, 0.074, 1.306, 0.081);
  }
  p.box(gold, 0, 0.569, -0.119, 1.147, 0.451, 1.525, 0, 0, 0, 0.081);
  p.box(gold, 0, 0.851, -0.65, 1.14, 0.423, 0.506, 0, 0, 0, 0.082);
  p.box(rubber, 0, 1.033, -0.111, 0.552, 0.176, 0.521);
  p.box(ink, 0, 1.251, -0.362, 0.57, 0.562, 0.137);
  p.box(gold, 0, 2, 0, 1.107, 0.143, 1.304, 0, 0, 0, 0.049);
  p.box(ink, 0, 1.921, 0.794, 0.916, 0.174, 0.139);
  p.box(ink, 0, 0.564, 0.87, 0.919, 0.166, 0.064);
  p.post(coral, -0.321, 2.13, -0.369, 0.071, 0.127);
  p.bar(ink, [0, 0.756, 0.31], [0, 1.251, 0.263], 0.054);
  p.post(ink, 0, 1.241, 0.257, 0.164, 0.037);
  p.bar(alloy, [-0.31, 1.024, 0.925], [-0.31, 1.32, 0.925], 0.076);
}
