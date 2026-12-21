// A hand-built isometric town. Coordinates in the town use a 2:1 projection.
const path = (d, fill, attrs = "") => `<path d="${d}" fill="${fill}" ${attrs}/>`;
const line = (d, color, width = 1, attrs = "") =>
  path(d, "none", `stroke="${color}" stroke-width="${width}" ${attrs}`);
const oval = (x, y, rx, ry, c, attrs = "") =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}" ${attrs}/>`;
const rect = (x, y, w, h, c, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`;
const g = (x, y, content, scale = 1, attrs = "") =>
  `<g transform="translate(${x} ${y}) scale(${scale})" ${attrs}>${content}</g>`;
const svgInstance = (id, x = 0, y = 0, s = 1) =>
  `<use href="#hc-${id}" transform="translate(${x} ${y}) scale(${s})"/>`;
const repeat = (n, cb) => Array.from({ length: n }, (_, i) => cb(i)).join("");
const diamond = (x, y, a, b, fill, attrs = "") =>
  path(`M${x} ${y - b}l${a} ${b} -${a} ${b} -${a} -${b}Z`, fill, attrs);
const L = "#fff2c6",
  S = "#d2a77b",
  T = "#2d6370",
  ink = "#214758",
  dark = "#275664";
const glass = ["#46a8aa", "#287687", "#96d4c2"];
const ivory = [L, "#d8b589", "#fff9dd"];
const red = ["#ee8751", "#b74f3d", "#ffb56b"];
const teal = ["#278a83", "#20626c", "#64c0a5"];
const brick = ["#e18a55", "#a95042", "#fabb7b"];
const gold = ["#ffc757", "#d7823c", "#ffe59a"];
const shadow = "#1a455c50";
const facade = (x, y, side, body) => `<g transform="matrix(1 ${side * 0.5} 0 1 ${x} ${y})">${body}</g>`;
function box(x, y, w, d, h, p = ivory, z = 0) {
  const [a, b, c] = p,
    X = x + (w - d) / 2,
    Y = y + (w + d) / 4 - z;
  return (
    path(`M${X} ${Y}l-${w} -${w / 2}v-${h}l${w} ${w / 2}Z`, a) +
    path(`M${X} ${Y}l${d} -${d / 2}v-${h}l-${d} ${d / 2}Z`, b) +
    path(`M${X} ${Y - h}l-${w} -${w / 2} ${d} -${d / 2} ${w} ${w / 2}Z`, c)
  );
}
function home(x, y, w, d, h, roof = red, walls = ivory, stories = 1, peak = 11) {
  const X = (w - d) / 2,
    Y = (w + d) / 4;
  let s = box(5, 5, w + 7, d + 6, 1, [shadow, shadow, shadow]) + box(0, 0, w, d, h, walls);
  for (const side of [1, -1]) {
    const len = side === 1 ? w : d,
      n = Math.max(1, Math.floor(len / 12)),
      unit = len / n;
    let a = rect(0, -h, len, 3, "#533a3738") + rect(0, -3, len, 3, "#684a452d");
    for (let i = 0; i < n; i++)
      for (let k = 0; k < stories; k++) {
        const win = unit * 0.52,
          left = (i + 0.5) * unit - win / 2,
          bottom = (-k * h) / stories;
        const door = i === 0 && !k && side === 1;
        const H = door ? h / stories - 4 : Math.min(11, (h / stories) * 0.55),
          top = bottom - H - (door ? 0 : 4);
        a +=
          rect(left - 1, top - 1, win + 2, H + 2, "#ffefc9", 1) +
          rect(left, top, win, H, side === 1 ? dark : ink, 1) +
          rect(left + 0.6, top + 1, win * 0.46, H - 2, door ? "#a96643" : "#63a6a7") +
          rect(left - 1.5, top + H, win + 3, 1.3, "#b58157");
      }
    s += facade(side === 1 ? X - w : X, side === 1 ? Y - w / 2 : Y, side, a);
  }
  return g(x, y, s + gable(0, -h, w + 5, d + 5, peak, roof));
}
function gable(x, y, w, d, h, p) {
  const X = x + (w - d) / 2,
    Y = y + (w + d) / 4;
  return (
    path(`M${X} ${Y}l${d} -${d / 2} -${d / 2} ${d / 4 - h}Z`, "#d39b6e") +
    path(`M${X + d / 2} ${Y - d / 4 - h}l-${w} -${w / 2} ${d / 2} ${h - d / 4} ${w} ${w / 2}Z`, p[1]) +
    path(`M${X} ${Y}l-${w} -${w / 2} ${d / 2} -${d / 4 + h} ${w} ${w / 2}Z`, p[0]) +
    line(`M${X + d / 2} ${Y - d / 4 - h}l-${w} -${w / 2}`, p[2], 2) +
    line(`M${X} ${Y}l${d / 2} -${d / 4 + h} ${d / 2} ${h - d / 4}`, "#ffeac0", 2) +
    line(`M${X} ${Y}l-${w} -${w / 2}`, p[1], 2) +
    repeat(3, (j) =>
      line(
        `M${X + ((j + 1) * d) / 8} ${Y - ((j + 1) * (d / 4 + h)) / 4}l-${w} -${w / 2}`,
        "#803c3024",
        1.4,
        'stroke-dasharray="5 1"',
      ),
    )
  );
}
const grove = (arr) => arr.map(([x, y, s = 1, id = 0]) => svgInstance("t" + id, x, y, s)).join("");
function pine(i) {
  const [shade, main, light] = [
    ["#31847a", "#6eb75e", "#b6d968"],
    ["#16766d", "#319871", "#7dc76c"],
    ["#ad6340", "#ef9656", "#ffd06d"],
    ["#106b67", "#28916a", "#80c16b"],
  ][i];
  return (
    `<g id="hc-t${i}">` +
    oval(5, 1, 13, 5, shadow) +
    rect(-1.6, -17, 3.2, 18, "#5a5143", 1) +
    (i === 3
      ? path("M-1 -56Q-19 -13 -2 -6Q16 -5 -1 -56", shade) +
        path("M-1 -56Q-18 -12 -2 -8L2 -34Z", main) +
        path("M-1 -56Q-8 -35 -6 -23L0 -39Z", light)
      : oval(1, -21, 13, 15, shade) +
        oval(-5, -19, 10, 10, main) +
        oval(-3, -26, 11, 12, main) +
        oval(6, -22, 6, 8, main) +
        oval(-6, -29, 7, 7, light) +
        oval(1, -31, 5, 4, light) +
        oval(-11, -22, 3, 3, light) +
        oval(-6, -33, 2, 1.5, "#e1e986")) +
    "</g>"
  );
}
const person = (x, y, color = "#e65e44", s = 1) =>
  g(
    x,
    y,
    svgInstance("walker", 0, 0, 1) +
      rect(-2.7, -9.7, 5.4, 6.5, color, 2.1) +
      oval(-1.3, -8.4, 1, 1, "#ffedc5"),
    s,
  );
function van(color) {
  return (
    oval(3, 1, 17, 6, shadow) +
    box(-5, -3, 17, 11, 11, [color, "#4b7274", "#ffefd1"]) +
    box(7, 2, 8, 11, 8, [color, "#43707d", color]) +
    path("M6 -1l6 -3v-4l-6 3Z M0 -4l5 2v-4l-5 -2Z", ink) +
    oval(-11, -1, 2.6, 3, ink) +
    oval(2, 5, 2.6, 3, ink) +
    oval(-11, -1, 1, 1.4, "#f2d8aa") +
    oval(2, 5, 1, 1.4, "#f2d8aa")
  );
}
const flag = (x, y, c = "#f56743") =>
  g(
    x,
    y,
    line("M0 0V-27", dark, 1.6) +
      oval(0, -28, 2, 2, "#ffe58c") +
      path("M1 -26Q6 -29 11 -26T24 -26L19 -21 24 -16Q18 -12 11 -16T1 -16Z", c),
  );
function bike() {
  const wheel = (x) => oval(x, x / 2 - 3, 3.4, 3.8, "none", 'stroke="#173f4d" stroke-width="1.4"');
  return (
    oval(0, 0, 11, 2.5, shadow) +
    wheel(-6) +
    wheel(6) +
    line("M-6 -6L-2 -10L1 -3L-6 -6M1 -3L4 -7L6 0M4 -7L5 -10", "#e56a34", 1.8) +
    line("M-2 -11L-1 -6L-3 -4M-1 -14L4 -9", T, 2.1, 'stroke-linecap="round"') +
    rect(-4, -16, 6, 7, "#ec6945", 2) +
    oval(0, -17, 2.6, 2.8, "#f9ca9e") +
    path("M-3 -18q2 -6 7 0Z", L)
  );
}
function sail(x, y, s = 1, flip = 1, c = "#fff5cf") {
  return (
    `<g transform="translate(${x} ${y}) scale(${s * flip} ${s})">` +
    path("M-8 2L-53 2L-22 7L-35 9L9 11L21 5Z", "#e2f7e89c") +
    oval(3, 6, 23, 4, "#0e69897a") +
    path("M-20 0L21 -4Q16 10 -7 7Q-16 6 -20 0", ink) +
    path("M-20 -1L21 -5Q13 4 -11 3Z", "#fff1cd") +
    line("M1 0V-46", dark, 1.6) +
    path("M-1 -44Q-19 -30 -19 -4L-1 -3Z", c) +
    path("M4 -38L19 -8L4 -5Z", "#fff8de") +
    path("M-3 -13L-17 -15L-18 -10L-3 -8Z", "#e9754f") +
    path("M1 -45L-10 -42L1 -39Z", "#f65842") +
    "</g>"
  );
}
function ship() {
  return (
    path("M-40 5l-38 1 15 4 -26 2 47 6 45 5 36 -7Z", "#c7f9ed9c") +
    oval(3, 8, 51, 13, "#18708e80") +
    path("M-53 -6L26 1L55 -5Q45 17 17 18L-36 12Z", "#243e51") +
    path("M-46 3L24 9Q43 7 53 -2L50 4Q45 12 23 14L-40 9Z", "#e36847") +
    path("M-53 -6L-33 -16L40 -11L55 -5L26 5Z", "#eed5a9") +
    repeat(3, (i) =>
      g(
        i * 18 - 6,
        -9 + i * 1.3,
        `<g transform="skewY(5)">${rect(0, 0, 16, 9, [T, "#e6774e", "#f3c452"][i])}${path("M0 0l7 -4h16l-7 4Z", L)}${repeat(4, (j) => rect(2 + j * 4, 1, 1, 7, "#172b3e38"))}</g>`,
      ),
    ) +
    path("M-37 -6V-24L-16 -22V-3Z", L) +
    path("M-16 -22L-8 -27V-9L-16 -3Z", "#c8b595") +
    path("M-39 -24l8 -5 25 2 -9 6Z", "#fff5dc") +
    line("M-34 -19l15 1", T, 4) +
    rect(-31, -39, 6, 12, T) +
    rect(-31, -40, 6, 5, "#e97149")
  );
}
function moving(content, d, dur, start) {
  return `<g>${content}<animateMotion dur="${dur}s" begin="-${start}s" path="${d}" repeatCount="indefinite"/></g>`;
}
const shore =
  "M-42 130Q80 79 239 115T535 112Q698 95 854 100T1060 114L1060 332 628 548 485 477 313 563 -42 385Z";
function defs() {
  return `<defs>
    <filter id="hc-grain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="2" stitchTiles="stitch"/>
      <feColorMatrix type="saturate" values="0"/>
    </filter>
    <linearGradient id="hc-sea" x2="0" y2="1"><stop stop-color="#a6e4d7"/><stop offset=".55" stop-color="#5fc5c5"/><stop offset="1" stop-color="#2896b5"/></linearGradient>
    <linearGradient id="hc-sky" x2="0" y2="1"><stop stop-color="#81c7e7"/><stop offset="1" stop-color="#ffedba"/></linearGradient>
    <linearGradient id="hc-haze" x2="0" y2="1"><stop stop-color="#f9e8c5" stop-opacity=".38"/><stop offset="1" stop-color="#f9e8c5" stop-opacity="0"/></linearGradient>
    <linearGradient id="hc-dome"><stop stop-color="#a9e4bf"/><stop offset=".3" stop-color="#64cbb1"/><stop offset=".72" stop-color="#29928c"/><stop offset="1" stop-color="#237275"/></linearGradient>
    <clipPath id="hc-land"><path d="${shore}"/></clipPath>
    ${repeat(4, pine)}
    <g id="hc-walker">${oval(1.5, 0.4, 4.4, 1.8, shadow)}${line("M-1 0L-1 -5M1.5 0L1 -5", ink, 1.8)}${oval(0, -11.5, 2.5, 2.8, "#fecc98")}${path("M-2.5 -11Q-4 -16 1 -15Q3 -15 3 -12L-1 -13Z", "#533c38")}</g>
    <g id="hc-lamp">${oval(2, 0, 5, 2, shadow)}${rect(-1, -18, 2, 18, dark)}${rect(-2.5, -2, 5, 3, T)}${oval(0, -19, 3, 3.5, "#fffbd1")}${path("M-4 -21L0 -25L4 -21Z", dark)}</g>
    <g id="hc-home1">${home(0, 0, 36, 28, 35, red, ivory, 2, 12)}</g>
    <g id="hc-home2">${home(0, 0, 28, 30, 27, teal, ["#ffe099", "#d09468", L], 1, 12)}</g>
    <g id="hc-home3">${home(0, 0, 27, 26, 42, ["#557993", "#345475", "#9cb7b8"], ivory, 2, 11)}</g>
    <g id="hc-home4">${home(0, 0, 29, 23, 26, red, ["#eea982", "#b55e48", L], 1, 12)}</g>
  </defs>`;
}
function backdrop(rng) {
  let a = rect(0, 0, 1000, 700, "url(#hc-sea)") + rect(0, 0, 1000, 129, "url(#hc-sky)");
  a += oval(757, 49, 44, 44, "#ffeeb779") + oval(757, 49, 35, 35, "#fff7c5");
  for (const [x, y, s] of [
    [70, 20, 0.7],
    [306, 36, 0.5],
    [636, 24, 0.5],
    [929, 16, 0.7],
  ])
    a += g(
      x,
      y,
      path("M-72 0Q-71 -9 -54 -9Q-46 -27 -27 -17Q-12 -59 21 -23Q44 -28 45 -12Q69 -13 74 0Z", "#fff8dc99"),
      s,
    );
  a +=
    path(
      "M0 66Q69 7 124 48T246 62Q316 23 388 72L500 88Q612 38 661 64T807 53Q879 -7 1000 44V106H0Z",
      "#89b8a9",
    ) + path("M0 75Q94 86 149 60T282 73Q388 100 463 68T610 82Q688 95 795 63T1000 69V111H0Z", "#609b92");
  a += repeat(78, (i) => {
    const x = i * 13,
      y = 105 + Math.sin(i * 0.66) * 5,
      h = (Math.cos(i * 0.24 + 1) + 1.4) * rng() * 29 + 7;
    return (
      rect(x, y - h, 16, h, i % 3 === 0 ? "#518a8d" : "#77a5a1") +
      rect(x, y - h, 5, h, "#90c2af") +
      rect(x + 2, y - h - 4, 9, 4, "#76aba1") +
      repeat(Math.floor(h / 9), (j) => rect(x + 6, y - h + 4 + j * 8, 8, 1.6, "#dde3b359"))
    );
  });
  a +=
    rect(0, 0, 1000, 125, "url(#hc-haze)") +
    path("M0 97 Q165 80 297 99T596 96T1000 88L1000 119H0Z", "#b8e0cd") +
    repeat(65, (i) =>
      line(`M${(rng() * 1000) | 0} ${98 + ((rng() * 24) | 0)}h${((rng() * 37) | 0) + 3}`, "#fffbd77d", 1.5),
    );
  for (const [x, y, s] of [
    [424, 45, 1],
    [449, 26, 0.7],
    [383, 29, 0.55],
    [80, 70, 0.7],
    [501, 588, 0.84],
    [849, 507, 0.9],
    [876, 485, 0.6],
    [889, 512, 0.5],
  ])
    a += g(
      x,
      y,
      line("M-10 -2q5 -2 10 4Q4 -5 11 -5", y > 100 ? "#fff7da" : "#386875", 2.3, 'stroke-linecap="round"'),
      s,
    );
  const waterY = (x) =>
    x < 313
      ? 406 + x * 0.5
      : x < 485
        ? 563 - (x - 313) * 0.5
        : x < 628
          ? 477 + (x - 485) * 0.5
          : 548 - (x - 628) * 0.5;
  for (let i = 0; i < 212; i++) {
    const x = (rng() * 1000) | 0,
      y = waterY(x) + 12;
    a += line(
      `M${x} ${y + ((rng() * (700 - y)) | 0)}q4 1 9 0t${4 + ((rng() * 17) | 0)} 0`,
      i % 4 ? "#e0faf361" : "#176e8529",
      i % 5 ? 1.5 : 2.4,
      'stroke-linecap="round"',
    );
  }
  a +=
    line("M-10 449L310 607L482 525L630 591L1019 395", "#a5f5db38", 51, 'stroke-linejoin="round"') +
    line(
      "M-10 454L307 614L484 540L625 602L1000 421",
      "#a7f9ea73",
      2.4,
      'stroke-linejoin="round" stroke-dasharray="2 10 22 9"',
    );
  a +=
    path(shore, "#0c68864d", 'transform="translate(0 27)" stroke="#a3f7df" stroke-width="4"') +
    path(shore, "#4b777b", 'transform="translate(0 21)"') +
    path(shore, "#95745c", 'transform="translate(0 15)"') +
    path(shore, "#dbb68b", 'transform="translate(0 8)"') +
    path(shore, "#aacf75");
  a += '<g clip-path="url(#hc-land)">';
  a += path("M0 133Q230 91 360 136T712 141Q852 86 1000 127V204H0Z", "#76b276");
  a += repeat(200, () =>
    oval((rng() * 1000) | 0, 100 + ((rng() * 425) | 0), (rng() * 13) | 0, 3, "#eff2a942"),
  );
  // Five avenues cross pedestrian squares and run down to the quays.
  let roads = "";
  for (let i = -2; i < 2; i++)
    for (const sign of [1, -1]) roads += `M-100 ${350 + 202 * (i + 0.5) - 283 * sign}l1200 ${600 * sign}`;
  a +=
    line(roads, "#7aa367", 41) +
    line(roads, "#f0d9ac", 38) +
    line(roads, "#dbc696", 29) +
    line(roads, "#7d9a9c", 24) +
    line(roads, "#f7efd5b5", 1.8, 'stroke-dasharray="11 9"');
  for (let i = -2; i <= 1; i++)
    for (let j = -2; j <= 1; j++) {
      const x = 466 + 202 * (i - j),
        y = 350 + 101 * (i + j);
      if (y < 90 || x < 0 || x > 1000) continue;
      a += diamond(x, y, 149, 74.5, "#8ebc6b") + diamond(x, y - 2, 149, 74.5, "#a8d67d");
    }
  for (const [x, y] of [
    [466, 249],
    [264, 350],
    [668, 350],
    [466, 451],
    [62, 249],
    [870, 249],
    [62, 451],
    [870, 451],
    [264, 148],
    [668, 148],
  ]) {
    a += diamond(x, y, 31, 15.5, "#80999a");
    for (const s of [1, -1])
      for (const t of [1, -1])
        a += g(
          x + 27 * s,
          y + 13.5 * t,
          repeat(5, (i) => line(`M${-10 + i * 4} ${(i - 2) * 2 * s * t}l6 ${-3 * s * t}`, "#f3f2d9", 2.8)),
        );
  }
  a +=
    line("M-42 385L313 563L485 477L628 548L1060 332", "#e6c596", 26) +
    line("M-42 385L313 563L485 477L628 548L1060 332", "#fff0bf", 8) +
    "</g>";
  for (let i = -1; i < 35; i++)
    a += svgInstance("t" + (i % 2 ? 1 : 0), i * 30 + 8, 122 + ((rng() * 17) | 0), 0.62);
  for (let i = -1; i < 28; i++)
    a += svgInstance("home" + ((i % 3) + 2 || 1), i * 39, 127 + ((rng() * 23) | 0), 0.6 + rng() * 0.22);
  a += '<rect y="44" width="1000" height="102" fill="url(#hc-haze)" opacity=".45"/>';
  return a;
}
function outskirts(x, y, type = 0) {
  let a = "";
  for (const [u, v, z, k] of [
    [-17, -40, 0.9, 3],
    [40, -26, 1, 4],
    [-64, -19, 0.92, 2],
    [-7, -7, 1, 1],
    [81, 1, 0.8, 2],
    [-84, 12, 0.91, 4],
    [26, 24, 1, 3],
    [-28, 37, 0.93, 2],
  ])
    a += svgInstance("home" + (((k + type) % 4) + 1), u, v, z);
  a += grove([
    [-112, 5, 0.82, 1],
    [-46, 4, 0.73],
    [9, 26, 0.65, 3],
    [66, 25, 0.75, 0],
    [-57, 41, 0.72, 1],
    [84, -22, 0.75, 3],
    [104, 9, 0.76],
    [0, 58, 0.85, 1],
    [-33, 53, 0.53],
    [45, 46, 0.6, 2],
  ]);
  return g(x, y, a);
}
function office(level, industry) {
  const h = 31 + level * 13,
    base = 8,
    w = 71,
    d = 62,
    X = (w - d) / 2,
    Y = (w + d) / 4;
  const accent =
    industry === "manufacturing" || industry === "goods" ? red : industry === "digital" ? glass : teal;
  let a =
    diamond(0, 0, 129, 64.5, "#e9dbb9") +
    diamond(0, 0, 122, 61, "#fae7be") +
    grove([
      [-100, -15, 1.08, 1],
      [-80, -33, 1.2, 3],
      [65, -26, 1.2],
      [88, -20, 0.9, 1],
    ]) +
    box(15, 7, 100, 78, 2, [shadow, shadow, shadow]) +
    box(0, 0, 103, 82, base, [L, S, "#fdf5da"]) +
    box(-31, -12, 57, 52, h - 10, ivory, base) +
    box(0, 0, w, d, h, glass, base);
  for (const side of [1, -1]) {
    const len = side === 1 ? w : d;
    let skin = "";
    for (let i = 0; i < 7; i++)
      skin += rect((i * len) / 7, -h, len / 14, h, side === 1 ? "#90e0d377" : "#144e655e");
    for (let i = 0; i <= 7; i++)
      skin += rect((i * len) / 7 - 1.2, -h, 2.4, h, side === 1 ? "#fbefc4" : "#bfdfc1");
    for (let i = 1; i < level + 2; i++)
      skin += rect(-1, -14 * i - 1, len + 2, 3.5, side === 1 ? L : "#bccec0");
    skin += rect(-1, -h, len + 2, 6, side === 1 ? L : "#dfd5ad");
    if (side === 1) skin += rect(25, -15, 22, 15, ink) + rect(35, -15, 2, 15, L) + rect(29, -12, 3, 7, T);
    a += facade(side === 1 ? X - w : X, side === 1 ? Y - w / 2 - base : Y - base, side, skin);
  }
  a +=
    box(0, 0, 79, 70, 4, ivory, base + h) +
    box(0, 0, 72, 63, 2, accent, base + h + 4) +
    box(0, 0, 58, 48, 5, ivory, base + h + 6) +
    box(0, 0, 51, 41, 2, accent, base + h + 11) +
    box(0, 0, 27, 21, 6, glass, base + h + 13) +
    box(0, 0, 30, 24, 2, gold, base + h + 19) +
    flag(1, -base - h - 21, "#e96148") +
    box(-39, 17, 38, 16, 3, gold, 21) +
    box(-46, 25, 33, 10, 3, ivory, 2) +
    box(-52, 29, 32, 8, 2, ivory) +
    grove([
      [75, 22, 0.75, 3],
      [89, 12, 0.83],
      [-82, 18, 0.77, 3],
      [-68, 30, 0.64, 1],
      [46, 43, 0.6],
      [-18, 54, 0.5, 1],
    ]);
  if (level >= 3)
    a += box(72, -4, 17, 17, 22 + level * 4, ivory) + box(72, -4, 20, 20, 4, teal, 22 + level * 4);
  a += facade(
    30,
    8,
    -1,
    rect(0, -37, 15, 28, ink, 1) +
      path("M2 -23L8 -34L8 -23ZM10 -31L14 -23L10 -23ZM2 -21H14L11 -18H4Z", "#ffe294"),
  );
  return (
    a +
    person(-53, 35, T) +
    person(-44, 41, "#ef6747") +
    person(7, 59, "#dd7d35") +
    svgInstance("lamp", -31, 46) +
    svgInstance("lamp", 29, 50)
  );
}
function commons() {
  let a =
    diamond(0, 0, 121, 60.5, "#eedbb0") +
    diamond(0, 0, 109, 54.5, "#8fc86e") +
    line("M-103 -14L53 54M-59 52L79 -23", "#f3dfa9", 12) +
    grove([
      [-95, -19, 0.9, 1],
      [-68, -31, 1.15, 3],
      [-62, -23, 0.75],
      [-39, -25, 1.2],
      [49, -24, 0.9, 1],
      [78, -25, 1.2, 3],
      [98, -7, 1.2],
    ]) +
    box(0, 0, 63, 60, 5, ivory) +
    box(0, 0, 52, 50, 24, glass, 4);
  for (let i = 0; i < 5; i++)
    a += rect(-51 + i * 12.8, -28 + i * 6.4, 4, 27, L) + rect(1 + i * 12.2, -3 - i * 6.1, 4, 27, "#dfd2a9");
  a +=
    box(0, 0, 63, 60, 5, ivory, 28) +
    oval(0, -34, 41, 17, "#236f69") +
    path("M-41 -34Q-35 -77 0 -78Q35 -77 41 -34Q0 -3 -41 -34", "url(#hc-dome)") +
    repeat(5, (i) =>
      line(`M0 -78Q${(i - 2) * 15} -68 ${(i - 2) * 13} ${-17 - Math.abs(i - 2) * 3}`, "#f5f2bc98", 2),
    ) +
    oval(0, -79, 5, 3, L) +
    oval(0, -83, 3, 4, "#ffbb4f") +
    grove([
      [-74, 16, 1.06],
      [-54, 29, 0.84, 1],
      [60, 19, 1.12, 1],
      [90, 17, 0.79],
      [30, 43, 0.69],
      [-13, 50, 0.6, 2],
    ]) +
    person(-23, 31, "#db6944") +
    person(-15, 36, T) +
    person(11, 40, "#cb6444") +
    svgInstance("lamp", -38, 43);
  return a;
}
function guild() {
  let a =
    diamond(0, 0, 132, 66, "#dfbc8a") +
    diamond(0, 0, 126, 63, "#f8deaf") +
    grove([
      [-94, -18, 1, 3],
      [-79, -24, 0.9, 1],
      [74, -25, 1, 3],
      [83, -24, 1.11],
    ]) +
    home(4, -6, 86, 44, 34, red, ivory, 2, 16) +
    box(-25, 10, 39, 38, 73, ivory) +
    box(-25, 10, 45, 44, 5, [L, "#bd8356", "#e7b46d"], 71) +
    path("M-69 -66L-24 -43L-24 -103Z", "#3a9b91") +
    path("M-24 -43L19 -66L-24 -103Z", "#216c74") +
    flag(-24, -102, "#e95f4b");
  for (const side of [1, -1]) {
    let clock =
      oval(0, 0, 10.3, 10.3, "#bb8354") +
      oval(0, 0, 8.6, 8.6, L) +
      line("M0 -7V0L5 2", ink, 2, 'stroke-linecap="round"');
    a += facade(side === 1 ? -44 : -6, -38, side, clock + rect(-6, 14, 12, 17, dark, 3));
  }
  a +=
    oval(19, 27, 19, 9, T) +
    oval(19, 24, 19, 9, L) +
    oval(19, 24, 16, 7, "#54c9ca") +
    oval(19, 24, 6, 3, "#98eee0") +
    line("M9 23Q17 -1 19 23Q19 -2 29 23M19 24V9", "#e0fafa", 1.7);
  return (
    a +
    grove([
      [-82, 13, 0.89],
      [-60, 33, 0.76, 3],
      [68, 13, 0.88, 3],
      [78, 19, 0.85, 1],
      [45, 38, 0.68],
    ]) +
    person(-27, 42, T) +
    person(-8, 48, "#af6242") +
    person(18, 49, "#da623f") +
    svgInstance("lamp", -43, 40) +
    svgInstance("lamp", 39, 45)
  );
}
function stall(color, i) {
  let a =
    box(0, 0, 36, 23, 12, ["#db9056", "#ac6342", "#fbd08a"]) +
    repeat(7, (j) =>
      oval(-18 + j * 4.6, -11 + (j - 3) * 2.1, 3.2, 2.4, ["#d3523d", "#72ae44", "#f9bb3f"][(j + i) % 3]),
    ) +
    line("M-29 -5V-31M6 11V-16M28 1V-26", "#754831", 2);
  for (let j = 0; j < 8; j++) {
    const c = j % 2 ? L : color;
    a += path(`M${j * 5 - 33} ${j * 2.5 - 29}l14 -15 5 2.5 -14 15v3q-2 2 -5 -2Z`, c);
  }
  return a + path("M-19 -44L8 -44L47 -24L21 -24Z", color) + path("M8 -23L21 -24L47 -24L27 -17Z", "#8b463434");
}
function market() {
  let a =
    diamond(0, 0, 145, 72.5, "#dfbb85") +
    diamond(0, 0, 134, 67, "#f3d5a0") +
    grove([
      [-96, -19, 1.08],
      [-75, -24, 0.98, 3],
      [91, -9, 0.81, 1],
      [106, 5, 0.73],
    ]) +
    home(0, -21, 66, 39, 30, red, ivory, 1, 12) +
    g(-63, 1, stall("#e15f49", 1), 0.95) +
    g(42, -3, stall("#238875", 1), 0.84) +
    g(-9, 28, stall("#e75f42", 2), 1.12) +
    g(55, 30, stall("#ffb433", 3), 0.8) +
    grove([
      [-90, 22, 0.73, 1],
      [-71, 30, 0.73, 0],
      [81, 26, 0.65, 3],
    ]) +
    svgInstance("lamp", -47, 43) +
    svgInstance("lamp", 37, 45);
  for (const [i, [x, y]] of [
    [-42, 19],
    [-28, 27],
    [12, 48],
    [21, 44],
    [37, 31],
    [76, 10],
    [-81, 13],
    [-35, 41],
    [3, 55],
  ].entries())
    a += person(x, y, [T, "#e9674a", "#716498", "#288a6f"][i % 4], 0.89);
  a += g(
    -65,
    35,
    oval(3, 1, 15, 7, shadow) +
      oval(0, -4, 11, 5, "#cf8455") +
      rect(-1, -20, 2, 17, dark) +
      oval(0, -20, 17, 8, L) +
      path("M-17 -20Q-15 -26 0 -29L-7 -13Q-16 -15 -17 -20M0 -29L2 -12Q10 -12 14 -16Z", "#db6048"),
  );
  return a;
}
function chimney(x, y, h, run) {
  let a =
    oval(x, y, 10, 4, "#9d543f") +
    path(`M${x - 9} ${y}l3 -${h}h12l3 ${h}Z`, "#c25742") +
    rect(x - 5, y - h, 5, h, "#f28a57");
  for (let i = 0; i < 2; i++) a += rect(x - 6 - i, y - h + 6 + i * 15, 12 + i * 2, 7, "#ffe5b9");
  a += oval(x, y - h, 7.4, 3.2, "#ffc188") + oval(x, y - h, 5.1, 2.1, ink);
  for (let j = 0; j < 4; j++)
    a += g(
      x + 5 + j * 6,
      y - h - 10 - j * 8,
      oval(
        0,
        0,
        5 + j * 2,
        5 + j * 2,
        "#fff5d9",
        run ? 'class="hc-steam" style="animation-delay:-' + j + 's"' : 'opacity=".55"',
      ),
    );
  return a;
}
function workshop(run) {
  return (
    diamond(0, 0, 130, 65, "#b1c4a1") +
    grove([
      [-102, -11, 0.92],
      [-79, -26, 1, 3],
      [93, -14, 0.93, 1],
    ]) +
    chimney(-37, -21, 59, run) +
    chimney(-11, -27, 79, run) +
    home(15, -10, 57, 52, 34, ["#718f9a", "#3b606b", "#add9d0"], brick, 2, 12) +
    home(-33, 7, 49, 34, 29, red, brick, 1, 13) +
    home(10, 20, 40, 31, 25, red, brick, 1, 9) +
    facade(
      15,
      35,
      -1,
      rect(0, -16, 21, 16, ink) + repeat(4, (i) => rect(1, -14 + i * 3.7, 19, 2.5, "#497a7e")),
    ) +
    box(-43, 29, 19, 16, 11, gold) +
    box(-61, 23, 15, 13, 9, ivory) +
    box(-43, 29, 16, 12, 8, brick, 11) +
    g(60, 19, van("#f3a044"), 0.81) +
    grove([
      [77, 17, 0.85, 1],
      [96, 14, 0.64],
      [-87, 13, 0.92, 3],
    ]) +
    person(-16, 45, T) +
    person(44, 32, "#ec6848")
  );
}
function docks(run) {
  let a =
    diamond(0, 0, 138, 69, "#edcd98") +
    home(13, -15, 70, 37, 30, teal, ivory, 1, 13) +
    box(-56, 3, 33, 23, 13, teal) +
    box(-28, 19, 34, 21, 14, red) +
    box(-56, 3, 31, 21, 12, gold, 13) +
    box(42, 11, 24, 20, 10, red) +
    box(65, 0, 20, 15, 11, teal) +
    box(52, 27, 27, 21, 9, gold) +
    grove([
      [-103, 1, 0.8],
      [-86, -11, 0.8, 3],
      [104, -11, 0.86, 1],
    ]);
  // Lattice wharf crane with a hanging load.
  a += g(
    -14,
    43,
    box(0, 0, 35, 28, 7, [T, ink, "#709597"]) +
      line("M-20 -7L-6 -78H6L23 -8M-20 -8L12 -46L-12 -46L21 -9", "#9b5c36", 7, 'stroke-linejoin="round"') +
      line("M-20 -9L-6 -79H6L23 -10M-20 -10L12 -48L-12 -48L21 -11", "#fdb43a", 4, 'stroke-linejoin="round"') +
      line("M-45 -91L0 -124L81 -96M0 -125V-89", "#6b5a46", 2) +
      line("M-44 -91H86", "#97603b", 12) +
      line("M-44 -93H86", "#ffc644", 9) +
      line("M-40 -93H86", "#ffed9b", 2, 'stroke-dasharray="3 6"') +
      rect(-46, -101, 24, 19, T, 1) +
      rect(-44, -100, 21, 6, "#6f9893") +
      box(6, -63, 16, 16, 16, gold) +
      facade(-10, -70, 1, rect(1, -10, 12, 8, T)) +
      line("M72 -88V-37M76 -88V-37", ink, 1.3) +
      g(
        74,
        -28,
        box(0, 0, 13, 10, 9, brick) + line("M-10 -10L0 -15L10 -10", T, 1.4),
        1,
        run ? 'class="hc-hoist"' : "",
      ),
  );
  return a + person(-52, 37, "#de684a") + person(32, 51, T) + svgInstance("lamp", -79, 24);
}
function beacon(x, y, run) {
  return g(
    x,
    y,
    oval(1, 4, 35, 17, "#37747c") +
      oval(1, -1, 35, 17, "#deb68e") +
      oval(1, -4, 31, 15, "#ffe8b3") +
      path("M-17 -4L-10 -66H10L17 -4Q1 9 -17 -4", L) +
      path("M5 -65L10 -66L17 -4Q11 1 6 2Z", "#bfa587") +
      path("M-15 -23L-13 -42Q0 -34 13 -42L15 -23Q1 -13 -15 -23", "#eb6747") +
      rect(-7, -15, 7, 13, ink, 3) +
      rect(-4, -53, 5, 8, T, 2) +
      oval(0, -64, 16, 6, ink) +
      rect(-10, -79, 20, 14, "#ffde7c") +
      rect(-4, -78, 8, 12, "#fffbd8") +
      rect(-7, -78, 2, 14, T) +
      rect(5, -78, 2, 14, T) +
      path("M-16 -79Q-1 -104 16 -79Z", "#e36248") +
      line("M0 -90V-100", ink, 2) +
      oval(0, -73, 21, 21, "#ffed8844", run ? 'class="hc-light"' : ""),
    0.87,
  );
}
const labels = {
  hq: ["Your company", 182, "M-8 7V-7H2V7M-4 -3h3M-4 1h3M3 -1H8V7H-9"],
  commons: ["Team", 107, "M-9 7Q-9 -1 -3 -1Q3 -1 3 7M-3 -8a3 3 0 1 0 .1 0M3 -6Q9 -6 6 -1Q10 1 9 6"],
  guild: ["Alliances", 136, "M0 -8L8 -5V0Q7 5 0 9Q-7 5 -8 0V-5ZM-4 0L-1 3L4 -3"],
  exchange: ["Market", 117, "M-9 -1L-6 -7H6L9 -1ZM-7 1V7H7V1M-2 7V2H2V7"],
  port: ["Harbor", 112, "M0 -3V8M0 -9a3 3 0 1 0 .1 0M-8 1Q-8 7 0 8Q8 7 8 1M-4 -1H4"],
  works: ["Workshop", 152, "M-8 7V-3L-2 0V-4L3 -1L4 -8H7L8 7ZM-5 3H-3M1 3H3"],
};
function spot(id, x, y, top, content, active) {
  const [name, w, icon] = labels[id],
    isOn = active === id,
    c = isOn ? "#fff5cd" : ink;
  return (
    `<g class="hc-place${isOn ? " hc-here" : ""}" data-place="${id}" tabindex="0" role="button" aria-label="${name}" transform="translate(${x} ${y})">` +
    diamond(0, 0, 149, 74.5, "transparent", 'class="hc-rim"') +
    content +
    g(
      0,
      -top,
      '<g class="hc-plate">' +
        rect(-w / 2, -16, w, 36, "#103d4d40", 15) +
        path("M-8 12L0 26L8 12Z", isOn ? ink : "#fff8d9") +
        `<rect class="hc-sign" x="${-w / 2}" y="-20" width="${w}" height="36" rx="14" fill="${isOn ? ink : "#fff9e4"}" stroke="${isOn ? "#ffde79" : "#765d4047"}" stroke-width="${isOn ? 3 : 1.4}"/>` +
        g(-w / 2 + 21, -2, line(icon, c, 2, 'stroke-linecap="round" stroke-linejoin="round"')) +
        `<text x="12" y="4.5" text-anchor="middle" fill="${c}" font-size="18" font-family="Avenir Next, Trebuchet MS, sans-serif" font-weight="700">${name}</text></g>`,
      1,
      'class="hc-name"',
    ) +
    "</g>"
  );
}
function pier(x, y, w, d) {
  const X = (w - d) / 2,
    Y = (w + d) / 4;
  return g(
    x,
    y,
    oval(4, 9, (w + d) / 2, 10, "#1579873a") +
      repeat(5, (i) => rect(X - (i * w) / 5 - 2, Y - (i * w) / 10 - 4, 5, 13, ink)) +
      rect(X + d - 5, Y - d / 2 - 4, 4, 15, ink) +
      box(0, 0, w, d, 6, ["#bd815c", "#794b37", "#dfaa68"]) +
      repeat(10, (i) =>
        line(
          `M${(w - d) / 2 - (i * w) / 10} ${(w + d) / 4 - 6 - (i * w) / 20}l${d} -${d / 2}`,
          "#b77a50",
          1.7,
        ),
      ),
  );
}
export function city({
  level = 1,
  active = "hq",
  traffic = 1,
  industry = "service",
  reduced = false,
  landmarks = [],
} = {}) {
  level = Math.min(5, Math.max(1, Number(level) | 0));
  const run =
    !reduced && !(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  let seed = 714;
  const rng = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  let out =
    `<svg class="harbour-city" viewBox="0 0 1000 700" preserveAspectRatio="none" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="Harbor town, six places to explore">
  <style>
    .harbour-city{display:block;isolation:isolate}
    .harbour-city .hc-place{cursor:pointer;outline:none}
    @media(max-width:1050px){.harbour-city .hc-plate{transform:scale(1.18)}}
    @media(max-width:610px){
      .harbour-city .hc-plate{transform:scale(1.53)}
      .harbour-city [data-place="works"] .hc-plate{transform:translate(-85px,19px) scale(1.42)}
      .harbour-city [data-place="commons"] .hc-plate{transform:translateY(16px) scale(1.53)}
    }
    .harbour-city .hc-rim{stroke:transparent;stroke-width:4;stroke-linejoin:round}
    .harbour-city .hc-here .hc-rim{stroke:#ffea93}
    .harbour-city .hc-place:hover .hc-rim,.harbour-city .hc-place:focus-visible .hc-rim{stroke:#fffad5;fill:#fff9b159}
    .harbour-city .hc-place:hover .hc-sign,.harbour-city .hc-place:focus-visible .hc-sign{stroke:#057872;stroke-width:3}
    .harbour-city .hc-place:focus-visible .hc-name{filter:drop-shadow(0 0 3px white)}
    @keyframes hc-steam{0%{opacity:0;transform:translate(-5px,7px)}40%{opacity:.62}100%{opacity:0;transform:translate(9px,-15px)}}
    @keyframes hc-light{50%{opacity:.1}}
    @keyframes hc-hoist{50%{transform:translateY(-10px)}}
    .harbour-city .hc-steam{animation:hc-steam 4s ease-out infinite}
    .harbour-city .hc-light{animation:hc-light 3s ease-in-out infinite}
    .harbour-city .hc-hoist{animation:hc-hoist 8s ease-in-out infinite}
    @media(prefers-reduced-motion:reduce){.harbour-city *{animation:none!important;transition:none!important}}
  </style>` +
    defs() +
    backdrop(rng);
  out +=
    outskirts(56, 159, 1) +
    outskirts(466, 156, 0) +
    outskirts(879, 151, 2) +
    grove([
      [153, 177, 0.85],
      [177, 165, 0.79, 1],
      [194, 151, 0.82, 3],
      [360, 178, 0.93, 1],
      [385, 192, 0.8],
      [568, 194, 1.05, 3],
      [778, 171, 0.84],
      [810, 188, 0.78, 2],
    ]) +
    outskirts(48, 339, 2) +
    grove([
      [139, 370, 1.14],
      [104, 390, 1, 1],
      [85, 397, 0.93, 3],
      [42, 389, 0.81],
      [123, 375, 0.8, 2],
    ]);
  out +=
    '<g transform="translate(1092 0) scale(-1 1)">' +
    pier(546, 534, 76, 22) +
    "</g>" +
    pier(720, 536, 69, 27) +
    pier(833, 464, 72, 25);
  // Buoys and schooner moorings along the channel.
  for (const [x, y] of [
    [240, 583],
    [184, 562],
    [130, 544],
    [899, 496],
    [841, 525],
  ])
    out += g(
      x,
      y,
      oval(2, 2, 9, 2.8, "#0d6b8a99") +
        path("M-5 0L-2 -12H2L5 0Q0 3 -5 0", "#f46c52") +
        rect(-3, -7, 6, 3, L) +
        oval(0, -13, 1.5, 1.5, L),
    );
  for (const [x, y] of [
    [66, 198],
    [146, 157],
    [305, 193],
    [387, 207],
    [688, 322],
    [725, 321],
    [728, 230],
    [831, 262],
    [881, 184],
    [962, 242],
    [125, 298],
    [39, 252],
    [299, 418],
    [422, 417],
    [548, 378],
    [598, 424],
    [657, 395],
    [868, 411],
    [348, 460],
    [731, 411],
    [167, 467],
  ]) {
    out += repeat(5, (j) =>
      oval(x + (j % 3) * 4, y + Math.floor(j / 3) * 3, 2.9, 1.8, j % 2 ? "#ecd24d" : "#f18364"),
    );
  }
  if (run) {
    const fleet = Math.min(7, Math.max(2, Math.ceil(+traffic || 1) + 2));
    const routes = [
      "M-40 198L466 451L1060 154",
      "M-40 300L62 249L264 350L668 148L1040 334",
      "M-40 198L264 350L466 249L668 350L1060 154",
    ];
    out += repeat(fleet, (i) =>
      moving(g(0, 0, van([red[0], L, teal[0], gold[0]][i % 4]), 0.81), routes[i % 3], 26 + i * 2, 4 + i * 7),
    );
    out += moving(bike(), "M-40 206L449 451L471 456L1050 167", 32, 11);
    out += moving(person(0, 0, "#f36545"), "M312 387L454 458L609 381L454 458Z", 42, 14);
    out += moving(person(0, 0, T), "M136 278L268 344L426 265L268 344Z", 39, 18);
  } else out += g(370, 403, van("#f7bd43"), 0.85) + g(591, 309, van(L), 0.87) + g(418, 436, bike());
  for (const [x, y, s] of [
    [108, 247, 1],
    [175, 291, 1],
    [347, 291, 0.9],
    [376, 364, 1],
    [601, 290, 0.9],
    [747, 370, 1],
    [873, 284, 1],
    [154, 440, 1],
    [610, 498, 0.95],
    [798, 434, 0.9],
  ])
    out += svgInstance("lamp", x, y, s);
  out += grove([
    [7, 221, 0.85, 3],
    [20, 212, 0.91, 0],
    [49, 224, 0.81, 3],
    [118, 226, 0.71, 0],
    [166, 239, 0.82, 3],
    [184, 223, 0.68, 1],
    [244, 304, 0.72, 1],
    [286, 306, 0.63],
    [324, 301, 0.65, 3],
    [714, 286, 0.7, 2],
    [756, 266, 0.85, 1],
    [794, 275, 0.82],
    [962, 252, 1.2, 1],
    [986, 260, 1, 2],
    [944, 226, 0.7, 1],
    [996, 300, 0.66, 3],
    [97, 284, 0.82],
    [98, 319, 0.87, 3],
    [57, 310, 0.76],
    [115, 282, 0.71, 1],
    [116, 407, 0.97, 0],
    [148, 417, 0.89, 1],
    [785, 359, 0.87, 0],
    [617, 345, 0.84, 1],
    [609, 322, 0.85],
    [584, 318, 0.82, 3],
    [468, 411, 0.78, 3],
    [480, 422, 0.7, 0],
    [421, 394, 0.84, 1],
    [584, 469, 0.9, 3],
    [501, 468, 0.74, 0],
    [695, 505, 0.85, 3],
    [720, 478, 0.7, 1],
  ]);
  out +=
    spot("commons", 264, 249, 106, commons(), active) +
    spot("guild", 668, 249, 133, guild(), active) +
    spot("works", 870, 350, 125, workshop(run), active) +
    spot("exchange", 264, 451, 112, market(), active) +
    spot("port", 668, 451, 111, docks(run), active) +
    spot("hq", 466, 350, 105 + level * 13, office(level, industry), active);
  out +=
    grove([
      [196, 482, 0.86],
      [226, 507, 0.78, 1],
      [322, 516, 0.95, 3],
      [295, 529, 0.81],
      [397, 487, 0.67, 1],
      [542, 479, 0.86, 1],
      [883, 386, 0.91, 3],
      [942, 369, 1.03, 1],
    ]) +
    beacon(345, 529, run) +
    sail(88, 527, 1.22, 1, "#ffd877") +
    sail(789, 507, 0.68, -1) +
    sail(933, 485, 1.12, 1) +
    sail(398, 621, 0.83, -1, "#ffdf8a");
  out += run
    ? moving(ship(), "M-80 618Q384 712 1090 603", 89, 48) +
      moving(sail(0, 0, 0.85, -1), "M1080 572Q820 550 517 610T-70 625", 116, 22)
    : g(590, 642, ship());
  if (landmarks.length) out += festival(landmarks, run);
  return (
    out +
    '<rect width="1000" height="700" filter="url(#hc-grain)" opacity=".052" pointer-events="none"/></svg>'
  );
}

function festival(ids, run) {
  let a = "";
  if (ids.includes(0)) {
    for (const [x, y, w, dy] of [
      [25, 272, 166, 53],
      [184, 378, 206, 71],
      [408, 451, 207, -82],
      [658, 402, 201, -64],
      [754, 154, 199, -67],
      [333, 130, 205, -36],
    ]) {
      const drop = 46;
      a += g(
        x,
        y,
        line(`M0 0 Q${w / 2} ${dy / 2 + drop} ${w} ${dy}`, ink, 1.5) +
          repeat(9, (j) => {
            const t = (j + 0.5) / 9,
              c = ["#f66545", "#ffce56", "#ee7453"][j % 3];
            return g(
              w * t,
              dy * t + 2 * t * (1 - t) * drop,
              oval(0, 8, 14, 14, "#ffdf7a40") +
                rect(-3, 0, 6, 4, ink) +
                oval(0, 9, 6, 7.5, c) +
                oval(-1, 9, 2.5, 7, "#ffed97") +
                rect(-2.5, 16, 5, 2, ink) +
                line("M0 18v4", c, 2),
            );
          }),
      );
    }
  }
  if (ids.includes(1)) {
    const colors = ["#f47647", "#ffd778", "#5ccea9", "#ea85a8", "#f99c4f", "#99dffd"];
    a += repeat(6, (j) => {
      const boat = sail(0, 0, 1.08 - (j % 3) * 0.12, j % 2 ? 1 : -1, colors[j]);
      return run
        ? moving(
            boat,
            `M1080 ${545 + j * 14}Q740 ${609 + j * 13} 430 ${576 + j * 13}T-80 ${584 + j * 11}`,
            35 + j * 4,
            5 + j * 6,
          )
        : g(517 + j * 83, 563 + (j % 2) * 40, boat);
    });
  }
  if (ids.includes(2)) {
    for (const [x, y, z, col] of [
      [358, 67, 0.9, "#e95d44"],
      [470, 46, 0.58, "#15948e"],
      [811, 88, 1.13, "#e58040"],
      [567, 82, 0.46, "#bd5b82"],
    ]) {
      const balloon =
        path("M-28 -8a28 27 0 1 1 56 0Q27 6 7 26H-7Q-27 6 -28 -8", col) +
        path("M-3 -35Q-33 -19 -4 26H4Q33 -19 3 -35Z", "#ffedbe") +
        path("M0 -35Q-14 -25 -1 26H1Q14 -25 0 -35", col) +
        line("M-7 25L-5 35H5L7 25", ink, 1.6) +
        rect(-6, 34, 12, 8, "#80543d", 1) +
        rect(-7, 33, 14, 3, "#ffc85d");
      a += g(x, y, run ? '<g class="hc-hoist">' + balloon + "</g>" : balloon, z);
    }
  }
  return '<g pointer-events="none" aria-hidden="true">' + a + "</g>";
}
