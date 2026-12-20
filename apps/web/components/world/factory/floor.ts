import { type Part, alloy, boxOfParts, deep, gold, honey, ink, jade, kraft, pallet, paper, pi, rubber, steel, teal, white, wood, yellow } from "./model";
import { forklift, operator, truck } from "./crew";

export const pitch = 5.2;
export const trackZ = 0.525;
export const trackY = 1.026;

export function shell(p: Part, first: boolean, last: boolean) {
  const floor = 0xe6e4d7, trim = 0xabbfbb;
  p.box(deep, 0, -0.418, 0, 5.184, 0.217, 11.865, 0, 0, 0, 0.063);
  p.box(0xbacac6, 0, -0.258, 0, 5.189, 0.229, 11.979);
  p.box(floor, 0, -0.085, 0, 5.19, 0.17, 11.996);
  for (let i = -3; i <= 3; i++) {
    p.box(steel, i * 0.704, -0.264, 5.987, 0.221, 0.066, 0.042);
    p.box(steel, i * 0.704, -0.264, -5.987, 0.221, 0.066, 0.042);
  }
  // Clerestory windows with a waist-high dado, ribbed plinth and steel frames.
  p.box(white, 0, 0.821, -5.646, 5.195, 1.636, 0.473);
  p.box(deep, 0, 0.419, -5.373, 5.197, 0.838, 0.079);
  for (let i = 0; i < 23; i++) p.box(teal, (i - 11) * 0.218, 0.439, -5.325, 0.072, 0.782, 0.034);
  p.box(steel, 0, 1.563, -5.653, 5.197, 0.117, 0.518);
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 1.299;
    p.box(i % 2 === 0 ? 0x9bc1c9 : 0x9fcbd0, x, 2.689, -5.731, 1.299, 2.105, 0.121);
    p.box(0xc3dbd5, x, 3.365, -5.657, 1.28, 0.623, 0.035);
    p.box(0xc3dbd5, x, 3.365, -5.819, 1.28, 0.623, 0.033);
    p.box(ink, x - 0.608, 2.717, -5.719, 0.083, 2.164, 0.298);
  }
  if (last) p.box(ink, 2.54, 2.717, -5.719, 0.108, 2.164, 0.298);
  p.box(ink, 0, 3.027, -5.72, 5.197, 0.083, 0.289);
  p.box(ink, 0, 3.815, -5.661, 5.2, 0.19, 0.468);
  p.box(white, 0, 3.953, -5.657, 5.199, 0.098, 0.562);
  // Service pipes, cable trays, bollards and cantilevered work lights.
  for (const [y, r, c] of [[1.224, 0.089, alloy], [1.02, 0.039, yellow], [1.412, 0.054, steel]]) {
    p.bar(c, [-2.598, y, -5.189], [2.598, y, -5.189], r);
  }
  for (const side of [-1, 1]) {
    const x = 2.478 * side;
    p.box(steel, x, 1.96, -5.368, 0.194, 3.924, 0.189);
    p.box(gold, x, 0.448, -5.27, 0.199, 0.895, 0.192);
    p.box(ink, x, 0.744, -5.162, 0.202, 0.12, 0.034);
    p.box(steel, side * 1.391, 3.674, -5.283, 0.067, 0.093, 0.815);
    p.box(steel, side * 1.391, 3.563, -4.936, 0.066, 0.24, 0.065);
    if (side < 0 ? first : last) {
      p.box(trim, side * 2.513, 0.149, -2.735, 0.171, 0.298, 5.467);
      p.box(gold, side * 2.516, 0.335, -2.766, 0.165, 0.076, 5.344);
      p.box(ink, side * 2.483, 1.96, -5.184, 0.203, 3.919, 0.173);
    }
    p.box(white, side * 2.356, 0.007, 2.071, 0.069, 0.011, 6.769);
  }
  p.box(steel, 0, 3.429, -4.93, 3.281, 0.114, 0.246);
  p.box(0xfff7cc, 0, 3.353, -4.894, 3.192, 0.077, 0.226);
  p.box(0xd3dbcf, 0, 0.009, -0.874, 4.483, 0.018, 4.854);
  p.box(white, 0, 0.014, 1.705, 5.2, 0.018, 0.123);
  p.box(gold, 0, 0.017, 1.875, 5.2, 0.019, 0.101);
  p.box(0xb8cbc1, 0, 0.013, 5.309, 5.196, 0.026, 1.118);
  p.box(white, 0, 0.036, 5.737, 5.2, 0.021, 0.058);
  p.box(white, 0, 0.036, 4.875, 5.2, 0.021, 0.058);
  for (let i = -2; i <= 2; i++) p.box(white, i, 0.035, 5.299, 0.371, 0.017, 0.049);
}

export function belt(p: Part, first: boolean, last: boolean) {
  const left = first ? -1.612 : -2.6, right = last ? 1.612 : 2.6;
  const width = right - left, center = (left + right) / 2;
  p.box(rubber, center, 0.813, trackZ, width, 0.198, 1.459);
  p.box(ink, center, 0.823, trackZ, width, 0.119, 1.56);
  p.box(steel, center, 0.692, trackZ, width, 0.071, 1.57);
  for (const side of [-1, 1]) {
    const z = trackZ + side * 0.734;
    p.box(teal, center, 0.879, z, width, 0.234, 0.103);
    p.box(yellow, center, 0.955, z + side * 0.061, width, 0.043, 0.022);
    for (const x of [left + 0.414, right - 0.413]) {
      p.box(ink, x, 0.414, z, 0.182, 0.788, 0.148);
      p.box(alloy, x, 0.078, z, 0.328, 0.111, 0.286);
      p.box(alloy, x, 0.808, z + side * 0.084, 0.096, 0.096, 0.04);
    }
  }
  const n = Math.ceil(width / 0.236);
  for (let i = 0; i < n; i++) {
    const x = left + (i + 0.5) * width / n;
    p.bar(i % 2 ? 0x9db5b5 : alloy, [x, 0.931, trackZ - 0.671], [x, 0.931, trackZ + 0.671], 0.095, 8);
  }
}

function protection(p: Part, x: number, z: number, length: number, yaw = 0) {
  p.at(x, 0, z, yaw, () => {
    for (const side of [-1, 1]) {
      p.post(ink, side * length / 2, 0.129, 0, 0.13, 0.234);
      p.post(gold, side * length / 2, 0.441, 0, 0.055, 0.737);
    }
    for (const y of [0.448, 0.811]) p.bar(yellow, [-length / 2, y, 0], [length / 2, y, 0], 0.043);
  });
}

export function dock(p: Part, outbound: boolean) {
  const side = outbound ? 1 : -1;
  p.at(side * 0.795, 0.015, 3.803, -side * 0.188, () => truck(p, outbound));
  for (const dx of [-1, 1]) {
    p.box(white, 0.795 * side + dx * 1.505, 0.048, 3.98, 0.095, 0.024, 3.83);
  }
  protection(p, side * 2.319, 3.501, 2.547, pi / 2);
  protection(p, -side * 0.875, 3.164, 1.917, pi / 2);
  operator(p, -side * 1.685, 2.54, side * 1.13, outbound ? 1 : 0);
  // Storage racks with spaced shelving and wrapped pallets.
  p.at(0, 0.02, -4.017, 0, () => {
    for (const x of [-2.134, 0, 2.134]) for (const z of [-0.704, 0.704]) {
      p.box(ink, x, 1.554, z, 0.115, 3.071, 0.125);
      p.box(yellow, x, 0.374, z, 0.154, 0.713, 0.151);
    }
    for (const y of [0.162, 1.635, 3.061]) {
      p.box(gold, 0, y, 0, 4.383, 0.119, 1.531);
      p.box(wood, 0, y + 0.081, 0, 4.22, 0.059, 1.447);
    }
    for (const col of [-1, 1]) for (const row of [0, 1]) {
      const y = row ? 1.754 : 0.279;
      pallet(p, col * 1.068, y, 0, 1.764, 1.28);
      for (const x of [-0.423, 0.423]) for (const z of [-0.31, 0.312]) {
        const cx = col * 1.068 + x;
        boxOfParts(p, cx, y + 0.222, z, 0.729, row === 1 ? honey : kraft);
        if (row === 0 && col === 1) boxOfParts(p, cx, y + 0.78, z, 0.704, honey);
      }
    }
  });
  pallet(p, side * 1.195, 0.032, -1.584, 1.851, 1.369);
  if (outbound) {
    for (const offset of [-0.41, 0.41]) boxOfParts(p, side * 1.195 + offset, 0.257, -1.54, 0.799, honey);
  } else {
    for (let j = 0; j < 5; j++) {
      const z = -1.584 + (j - 2) * 0.255;
      p.bar(alloy, [-2.184, 0.393, z], [-0.272, 0.393, z], 0.127);
      p.bar(ink, [-2.181, 0.393, z], [-0.258, 0.393, z], 0.087);
    }
    for (const x of [-1.947, -0.512]) p.box(ink, x, 0.401, -1.588, 0.073, 0.287, 1.289);
  }
  // Side docking terminal.
  p.at(-side * 1.298, 0.022, -1.51, side * 0.426, () => {
    p.box(deep, 0, 0.671, 0, 1.087, 1.331, 0.827, 0, 0, 0, 0.051);
    p.box(jade, 0, 1.355, 0, 1.183, 0.127, 0.866);
    p.box(ink, 0, 1.614, -0.071, 0.748, 0.462, 0.118, 0, 0, -0.28);
    p.box(0x74d4be, 0, 1.636, 0.002, 0.662, 0.381, 0.037, 0, 0, -0.28);
    p.box(white, 0, 0.827, 0.418, 0.728, 0.348, 0.019);
    for (const x of [-0.2, 0.2]) p.box(ink, x, 0.831, 0.439, 0.073, 0.191, 0.038);
  });
}

export function aisle(p: Part, kind: "assembly" | "quality" | "packing") {
  if (kind === "assembly") {
    p.at(-0.563, 0.021, 3.557, 1.214, () => forklift(p));
    protection(p, 0, 2.144, 3.993);
    return;
  }
  if (kind === "quality") {
    for (let i = 0; i < 8; i++) p.box(paper, 1.272, 0.038, 2.232 + 0.332 * i, 1.017, 0.019, 0.158);
    operator(p, -0.263, 2.684, -2.269, 2);
    protection(p, -1.866, 2.294, 0.794);
    return;
  }
  p.at(0.83, 0.032, 3.292, -0.18, () => {
    pallet(p, 0, 0, 0, 1.798, 1.661);
    for (const x of [-0.39, 0.39]) for (const z of [-0.357, 0.357]) boxOfParts(p, x, 0.225, z, 0.73, honey);
    boxOfParts(p, 0.402, 0.783, -0.331, 0.709);
  });
  operator(p, -0.693, 3.61, 1.747, 3);
  protection(p, 0.659, 2.126, 2.29);
}
