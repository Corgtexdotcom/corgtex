// The Meridian archipelago. All the scenery and ships are drawn here in local SVG coordinates.
import { cities as ports } from "./catalog.mjs";
const names = ports.map((port) => port.name);
const cities = [
  [521, 292],
  [192, 144],
  [851, 145],
  [188, 449],
  [853, 453],
];
const smallCities = [
  [310, 308],
  [138, 136],
  [482, 135],
  [137, 481],
  [482, 483],
];
const ink = "#153f50",
  sun = "#fff4cf",
  foam = "#edffed",
  gold = "#ffc247",
  sunset = "#ef6745";
const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");
const p = (d, fill, extra = "") => `<path d="${d}" fill="${fill}" ${extra}/>`;
const stroke = (d, col, w = 1, extra = "") =>
  p(d, "none", `stroke="${col}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round" ${extra}`);
const g = (x, y, body, k = 1, attr = "") =>
  `<g transform="translate(${x} ${y}) scale(${k})" ${attr}>${body}</g>`;
const ellipse = (x, y, rx, ry, c, a = "") =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}" ${a}/>`;
const rect = (x, y, w, h, c, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`;
const shadow = (x, y, w, h) => ellipse(x, y, w, h, "#16434b", 'opacity=".21"');
const fly = (d, col = ink) => stroke(d, col, 2.1);
const compass = (x, y, k) =>
  g(
    x,
    y,
    `<g opacity=".82">
  <circle r="32" fill="none" stroke="${foam}" stroke-opacity=".65"/><circle r="24" fill="none" stroke="${foam}" stroke-dasharray="1 5.28" stroke-width="2"/>
  ${repeat(4, (i) => `<g transform="rotate(${i * 90})">${p("M0-38L7 0H0Z", i === 0 ? "#ff8055" : foam)}${p("M0-38L-7 0H0Z", ink)}</g>`)}
  ${ellipse(0, 0, 3.2, 3.2, gold)}<text y="-45" fill="${foam}" text-anchor="middle" font-weight="800" font-size="14">N</text></g>`,
    k,
  );
const terrain = [
  "M-149-4Q-143-26-112-29L-99-48Q-78-62-53-57L-21-69L1-63L25-74L66-60L77-49Q106-55 120-32L148-21L158-4L139 13L147 26L114 44L89 41L74 57L45 55L27 72L-5 68L-30 78L-57 64L-77 64L-101 47L-126 42L-138 27L-129 20Z",
  "M-144-9L-126-21L-116-39L-85-46L-69-59L-49-57L-27-70Q-4-80 23-64L49-66L67-50L97-44L112-28L138-19L143-3L124 14L129 33Q111 53 80 48L66 58L48 54L28 68L-6 65L-17 76L-56 65L-92 43L-108 44L-133 27L-128 11Z",
  "M-150-3L-142-20L-121-18L-115-34L-96-35L-80-56L-66-55L-47-72L-10-67L10-76L29-66L47-72L79-57L88-41L109-38L134-25L147-9L138 1L147 13L118 30L119 42L82 49L69 43L44 64L26 62L13 73L-10 69L-19 79L-55 67L-70 53L-87 55L-114 35L-137 36L-128 18L-147 14Z",
  "M-145-7Q-129-30-94-32Q-89-55-51-54Q-33-77 6-59Q26-64 43-48Q90-52 101-31Q146-28 145 0Q127 32 89 21Q43 9 49 31Q67 59 31 67Q-1 81-32 63Q-60 66-82 48Q-126 52-124 25Q-151 13-145-7Z",
  "M-146-1L-129-25L-100-25L-88-39L-67-46L-64-57L-26-69L5-60L39-65L65-54L75-43L97-43L117-27L137-33L149-13L139 4L145 20L126 35L108 35L94 47L58 56L32 50L20 62L-17 72L-38 61L-62 65L-85 53L-97 35L-122 33L-138 21L-125 14Z",
];
const greens = ["#acd16e", "#aed76f", "#8ab6a6", "#b0d565", "#8acdb0"];
const sands = ["#ffd789", "#f2d481", "#dee5cf", "#ffe3a3", "#f6d68d"];
const fields = ["#409566", "#48a269", "#56998c", "#63b675", "#5bb69e"];
function ground(i, selected, id) {
  const ring = (k, dy, c, alpha, edge = "", width = 1) =>
    `<g transform="translate(0 ${dy}) scale(${k})" opacity="${alpha}"><use href="#${id}-coast-${i}" fill="${c}" ${edge ? `stroke="${edge}" stroke-width="${width}" stroke-linejoin="round"` : ""}/></g>`;
  return (
    ring(1.23, 6, "#56d2cb", 0.23, "#b3ede2", 1.2) +
    ring(1.145, 7, "#69ddcc", 0.48) +
    ring(1.078, 6, "#a2ead4", 0.76, "#c3fff2", 1.4) +
    (selected ? ring(1.14, 7, "none", 0.95, "#faffdc", 2.5) : "") +
    ring(1.03, 7, "#3a9e92", 1, "#edfff6", 2) +
    ring(1, 7, "#a87050", 1) +
    ring(1, 4, "#d59b5c", 1) +
    ring(1, 0, sands[i], 1) +
    ring(i === 3 ? 0.78 : 0.92, -3, fields[i], 1) +
    ring(i === 3 ? 0.77 : 0.91, -6, greens[i], 1)
  );
}
// Buildings are offset from the ground using a single 2:1 projection.
const plaster = ["#fff5d6", "#dcc29b", "#fffcdf"];
const bronze = ["#e87845", "#a74d32", "#ffa456"];
const slate = ["#32767b", "#205469", "#529598"];
const glass = ["#4fbbbd", "#237e95", "#afe8d0"];
const stone = ["#f0cf9d", "#ce9067", "#ffedbb"];
const navy = ["#336079", "#17495d", "#8caeaa"];
const grape = ["#9184c8", "#564d95", "#c4c5ec"];
function block(x, y, w, d, h, [a, b, c], base = 0) {
  const tip = x + (w - d) / 2,
    bottom = y + (w + d) / 4 - base;
  return (
    p(`M${tip} ${bottom}l-${w} -${w / 2}v-${h}l${w} ${w / 2}Z`, a) +
    p(`M${tip} ${bottom}l${d} -${d / 2}v-${h}l-${d} ${d / 2}Z`, b) +
    p(`M${tip} ${bottom - h}l-${w} -${w / 2}l${d} -${d / 2}l${w} ${w / 2}Z`, c)
  );
}
function tower(x, y, w, h, color, lights, base = 0) {
  const rows = Math.max(1, Math.floor((h - 3) / 6)),
    count = Math.floor((w - 2) / 5);
  let windows = "";
  for (const sign of [-1, 1])
    windows += `<g transform="matrix(${sign} -.5 0 1 ${x} ${y + w / 2 - base - h})">${p(
      repeat(count, (j) =>
        repeat(rows, (r) => `M${2 + j * 5} ${3 + r * 6}h2.4v${r === rows - 1 ? h - 5 - r * 6 : 4}h-2.4Z`),
      ),
      lights,
    )}</g>`;
  return (
    (base ? "" : shadow(x + 5, y + 1, w + 5, w * 0.51)) +
    block(x, y, w, w, h, color, base) +
    windows +
    block(x, y, w + 1, w + 1, 2, color, h + base)
  );
}
function cottage(x, y, k = 1, roof = bronze, wall = plaster) {
  return g(
    x,
    y,
    shadow(3, 3, 21, 8) +
      block(0, 0, 15, 19, 13, wall) +
      p("M-19-13L-12-27L-2-23L-2-4Z", wall[0]) +
      p("M-12-27L8-37L19-23L-2-12Z", roof[2]) +
      p("M-20-17L-12-27L8-37L-1-26Z", roof[1]) +
      p("M-20-17L-12-27L-2-12L-2-9L-12-23L-20-14Z", roof[0]) +
      p("M-2-12L19-23V-20L-2-9Z", roof[1]) +
      p("M-13 2V-8L-8-5V5Z", ink) +
      p("M2-2V-7L7-10V-5ZM10-6V-11L14-13V-8Z", ink) +
      ellipse(-12, -14, 1.7, 2, ink),
    k,
  );
}
function tree(x, y, k = 1, pine = false) {
  const b = pine
    ? p("M-8-6L-4-13L-7-13L-3-21L-5-21L0-31L5-21L3-21L7-13L4-13L8-6Q0-2-8-6Z", "#176463") +
      p("M-8-6L-4-13L-7-13L-3-21L-5-21L0-31L-1-21L1-21L-2-13H1L-2-5Z", "#409567")
    : ellipse(0, -13, 8.5, 11, "#247354") +
      ellipse(-2, -16, 7, 9, "#56a450") +
      ellipse(-4, -19, 4, 5, "#97c856");
  return g(x, y, shadow(4, 0, 10, 3) + rect(-1.3, -11, 2.6, 12, "#815f42") + b, k);
}
const grove = (a, pine = false) => a.map(([x, y, k]) => tree(x, y, k, pine)).join("");
function hill(x, y, k = 1, snow = false) {
  const shades = snow ? ["#567b8f", "#89a5ad", "#b4c9c4"] : ["#41895f", "#71b065", "#97c769"];
  return g(
    x,
    y,
    shadow(7, 1, 53, 14) +
      p("M-56-2L-38-25L-28-29L-8-65L2-79L10-73L24-42L32-39L54-3L22 9L-7 13Z", shades[1]) +
      p("M2-79L10-73L24-42L32-39L54-3L22 9L-7 13L8-15L1-13L12-33L5-39Z", shades[0]) +
      p("M-56-2L-38-25L-28-29L-8-65L2-79L-7-46L-15-39L-17-24L-31-15L-36 1Z", shades[2]) +
      (snow
        ? p("M-28-29L-8-65L2-79L10-73L24-42L31-39L35-30L16-40L13-34L2-51L-8-36L-8-45Z", "#fff9ec") +
          p("M2-79L10-73L24-42L31-39L35-30L16-40L13-34L9-47L12-47Z", "#cde7ef")
        : ""),
    k,
  );
}
const apron = (d, w = 5) => stroke(d, "#755d38", w + 2, 'opacity=".19"') + stroke(d, "#ffe4aa", w);
function dock(x, y, flip = 1, len = 35) {
  return `<g transform="translate(${x} ${y}) scale(${flip} 1) skewY(25)">${
    rect(0, 0, len, 10, "#976149") +
    rect(0, -1, len, 8, "#e0a660") +
    repeat(Math.floor(len / 5) - 1, (i) => rect(4 + i * 5, -1, 1, 8, "#b77548")) +
    [3, len - 4]
      .map(
        (x) =>
          rect(x, -5, 3, 7, ink) + rect(x, 4, 3, 7, ink) + rect(x, -5, 3, 2, sun) + rect(x, 4, 3, 2, sun),
      )
      .join("")
  }</g>`;
}
function keep(x, y, k = 1) {
  return g(
    x,
    y,
    shadow(4, 0, 16, 5) +
      p("M-9 0L-5-40H5L9 0Q0 4-9 0Z", sun) +
      p("M0-40H5L9 0Q5 2 0 2Z", "#e3c7ae") +
      p("M-6-32Q0-30 6-32L7-23Q0-20-7-23ZM-8-14Q0-11 8-14L9-5Q0-2-9-5Z", sunset) +
      rect(-8, -43, 16, 4, ink) +
      rect(-5, -52, 10, 9, ink) +
      rect(-3, -51, 6, 7, gold) +
      p("M-8-52L0-60L8-52Z", sunset) +
      stroke("M0-60V-65", ink, 1.2),
    k,
  );
}
function vane(x, y, k = 1) {
  return g(
    x,
    y,
    shadow(4, 0, 15, 4) +
      p("M-10 0L-6-32H7L11 0Z", "#fff3d2") +
      p("M2-31H7L11 0H5Z", "#c39d7d") +
      p("M-10-28L-7-35L0-40L8-35L11-28Z", "#d4502e") +
      rect(-3, -8, 5, 8, "#684e42") +
      g(
        0,
        -27,
        `<g class="ma-spin">${repeat(4, (i) => `<g transform="rotate(${i * 90 + 26})">${p("M1-8H7V-31H1Z", "#fff9e8", 'stroke="#c48240" stroke-width=".9"') + stroke("M0 0V-32", "#8f5336", 2) + repeat(4, (j) => rect(1, -12 - j * 5, 6, 0.8, "#dcaa6a"))}</g>`)}${ellipse(0, 0, 3.5, 3.5, "#bc5526")}</g>`,
      ),
    k,
  );
}
function grain(x, y, k = 1) {
  return g(
    x,
    y,
    shadow(2, 0, 11, 4) +
      rect(-8, -28, 16, 28, "#b2cdd1") +
      rect(-6, -28, 6, 28, "#f8f4d7") +
      rect(4, -28, 4, 28, "#73999d") +
      ellipse(0, -28, 8, 3, "#5f8793") +
      p("M-8-28L0-35L8-28Q0-24-8-28Z", "#d9e8dc"),
    k,
  );
}
function farm() {
  const plot = (x, y, col, a = 20, b = 16) =>
    g(
      x,
      y,
      `<g transform="matrix(1 .5 -1 .5 0 0)">${rect(0, 0, a, b, col) + repeat(Math.floor(a / 4), (i) => rect(i * 4 + 1, 0, 1.8, b, "#fff5ab"))}</g>`,
    );
  return (
    hill(-51, -25, 0.62) +
    hill(-9, -33, 0.45) +
    hill(61, -19, 0.54) +
    grove([
      [-106, -15, 0.65],
      [-88, -17, 0.73],
      [-76, -5, 0.81],
      [56, -24, 0.87],
      [77, -18, 0.7],
      [91, -11, 0.9],
    ]) +
    plot(-94, -14, "#9fc348", 30, 25) +
    plot(-63, 3, "#e4a538", 33, 26) +
    plot(-33, 20, "#d29424", 35, 17) +
    plot(29, -35, "#ffba39", 28, 26) +
    plot(61, -18, "#abbe46", 37, 25) +
    plot(38, 2, "#e8a333", 25, 30) +
    plot(85, 4, "#f6bd3f", 30, 13) +
    apron("M-97 17L-71 4Q-45-7-25 0L5 16Q22 25 38 35L64 52", 4) +
    grain(-14, -14, 0.94) +
    grain(-1, -8, 1.05) +
    cottage(-35, -1, 1.13, bronze, ["#ea7249", "#b54935", "#ffd98d"]) +
    cottage(-10, 10, 0.75, slate) +
    vane(29, -5, 1.32) +
    grove([
      [-106, 16, 0.95],
      [-90, 18, 0.61],
      [-69, 29, 0.87],
      [-54, 33, 0.54],
      [10, 34, 0.8],
      [60, 24, 0.9],
      [75, 24, 0.67],
      [97, 8, 0.7],
    ]) +
    cottage(51, 38, 0.78) +
    dock(73, 39) +
    cottage(79, 30, 0.6, slate) +
    tree(-22, 47, 0.77)
  );
}

function stack(x, y, k = 1) {
  return g(
    x,
    y,
    shadow(2, 0, 9, 4) +
      p("M-7 0L-4-48H4L7 0Z", "#d35335") +
      p("M0-48H4L7 0H2Z", "#913e2d") +
      p("M-5-41H5V-34H-5ZM-6-24H6V-17H-6Z", sun) +
      rect(-5, -50, 10, 3, ink) +
      ellipse(0, -50, 5, 1.8, "#4f4740") +
      `<g class="ma-smoke">${[
        [1, -56, 4],
        [5, -61, 5],
        [12, -65, 6],
        [20, -69, 7],
        [28, -73, 6],
      ]
        .map(([x, y, r]) => ellipse(x, y, r, r, "#f8fbf5"))
        .join("")}</g>`,
    k,
  );
}
function smelter(x, y, k = 1) {
  const ridge = (i) =>
    g(
      i * 11,
      i * 5.5,
      p("M-20-16V-25L-9-11Z", "#904232") +
        p("M-20-25L2-36V-26L-20-15Z", "#7aa9ad") +
        p("M-20-25L2-36L13-22L-9-11Z", "#496d73") +
        stroke("M-20-25L2-36", "#b8c3bd", 2),
    );
  return g(
    x,
    y,
    shadow(4, 0, 34, 10) +
      block(0, 0, 33, 22, 16, bronze) +
      g(-7, -5, repeat(3, ridge)) +
      repeat(6, (i) => p(`M${-24 + i * 5} ${-13 + i * 2.5}l3 1.5v6l-3-1.5Z`, "#325566")) +
      p("M10 11V-1L22-7V5Z", ink) +
      stroke("M13 6L20 2M13 2L20-2", "#659499", 1.2),
    k,
  );
}
function ironvale() {
  return (
    hill(-70, -22, 0.97, true) +
    hill(49, -22, 1.01, true) +
    hill(-19, -26, 1.33, true) +
    hill(97, -8, 0.7, true) +
    grove(
      [
        [-100, -8, 0.97],
        [-119, 2, 0.8],
        [-87, -15, 1.3],
        [-65, -10, 0.69],
        [55, -13, 0.86],
        [90, -6, 0.81],
        [108, 5, 1.25],
        [121, 2, 0.8],
      ],
      true,
    ) +
    apron("M-121 16L-64-3L-9 20L45-3L99 27", 6) +
    stroke("M-92 22L-60 9L20 45L95 17", "#795b4c", 5) +
    stroke("M-92 22L-60 9L20 45L95 17", "#d8b78c", 3.4, 'stroke-dasharray="1 3"') +
    stack(21, -7, 1.22) +
    stack(40, -1, 0.93) +
    stack(56, 5, 0.7) +
    smelter(20, 9, 1.1) +
    smelter(60, 21, 0.75) +
    grain(-61, 2, 0.91) +
    grain(-49, 6, 0.86) +
    cottage(-79, 15, 0.91, slate) +
    cottage(-32, 15, 0.9, bronze) +
    grove(
      [
        [-99, 14, 0.85],
        [-92, 23, 0.65],
        [-53, 28, 0.68],
        [-67, 30, 0.93],
        [-28, 36, 0.57],
        [0, 42, 0.9],
        [80, 28, 0.67],
        [91, 21, 0.91],
      ],
      true,
    ) +
    dock(-81, 37, -1) +
    block(37, 28, 16, 8, 6, navy) +
    block(52, 34, 15, 8, 6, slate) +
    block(26, 34, 18, 8, 6, bronze)
  );
}
function clocktower() {
  return g(
    7,
    9,
    shadow(13, 2, 28, 9) +
      tower(0, 0, 22, 63, stone, ink) +
      block(0, 0, 26, 26, 5, slate, 57) +
      block(0, 0, 21, 21, 22, plaster, 62) +
      block(0, 0, 25, 25, 4, slate, 83) +
      p("M-13-86L0-115L13-86L0-79Z", "#e4863d") +
      p("M0-115L13-86L0-79Z", "#b94c30") +
      [-1, 1]
        .map(
          (sign) =>
            `<g transform="matrix(${sign} -.5 0 1 ${sign * 10.5} -68)">${
              ellipse(0, 0, 8, 8, ink) + ellipse(0, 0, 6.5, 6.5, sun) + stroke("M0-4V0L3 2", ink, 1.55)
            }</g>`,
        )
        .join("") +
      rect(-0.9, -132, 1.8, 19, ink) +
      p("M1-132L19-129L1-124Z", "#fa6a40") +
      ellipse(0, -114, 3.3, 3.3, gold),
  );
}
function crane(x, y, k = 1) {
  return g(
    x,
    y,
    shadow(3, 0, 17, 4) +
      stroke("M-10 1L-2-37L8 1M-7-16H5M-7-16L6-3M-1-33L6-16", ink, 3) +
      stroke("M-16-34L-3-57L33-49ZM-2-36L-3-57M-16-34L32-49", "#e76a36", 3.3) +
      stroke("M32-48V-21L29-19M-16-34L-2-53L28-48", ink, 1.3) +
      block(-7, -35, 11, 10, 8, ["#ffbd56", "#b05a34", "#ffd67a"]) +
      rect(-11, -41, 4, 4, ink) +
      rect(25, -19, 13, 8, sunset),
    k,
  );
}
function port() {
  return (
    grove([
      [-93, -18, 0.9],
      [-102, -15, 0.7],
      [-84, -24, 1],
      [93, -11, 0.9],
      [100, -18, 0.74],
    ]) +
    p("M-98 13L-8-43L104 3L26 53Z", "#efc98c") +
    apron("M-116 10L-52-22L80 38L111 23M-88 25L-33-1L30 31L92-3", 7) +
    tower(-62, -18, 18, 31, plaster, ink) +
    tower(-34, -23, 22, 51, glass, ink) +
    tower(-30, -22, 15, 12, slate, foam, 53) +
    tower(43, -30, 17, 34, bronze, ink) +
    tower(67, -17, 17, 21, plaster, ink) +
    tower(-10, -24, 20, 45, stone, ink) +
    tower(42, -2, 24, 71, slate, "#9ad6ca") +
    tower(42, -2, 18, 14, slate, sun, 72) +
    tower(-42, 6, 18, 33, plaster, ink) +
    cottage(-72, 8, 0.88) +
    clocktower() +
    cottage(69, 3, 0.94, bronze) +
    cottage(47, 18, 0.85, bronze) +
    cottage(-27, 25, 0.72, slate) +
    cottage(-57, 23, 0.71, bronze) +
    grove([
      [-103, 18, 0.92],
      [-87, 23, 0.68],
      [-17, 31, 0.68],
      [-6, 36, 0.75],
      [34, 33, 0.9],
      [53, 31, 0.66],
      [75, 20, 0.93],
    ]) +
    dock(-92, 37, -1, 39) +
    dock(-63, 51, -1, 28) +
    dock(101, 28, 1, 49) +
    dock(70, 48, 1, 37) +
    block(102, 17, 30, 15, 6, navy) +
    block(91, 25, 30, 15, 6, stone) +
    block(101, 18, 19, 10, 7, bronze, 6) +
    crane(108, 8, 1.02) +
    keep(-112, 13, 0.88) +
    tower(13, 36, 14, 19, plaster, ink) +
    block(13, 36, 10, 10, 4, bronze, 21) +
    tree(-30, 43, 0.8) +
    tree(29, 44, 0.8)
  );
}
function palm(x, y, k = 1, flip = 1) {
  return `<g transform="translate(${x} ${y}) scale(${k * flip} ${k})">${
    shadow(8, 0, 15, 3.4) +
    stroke("M0 0Q-3-18 6-39", "#a36235", 4.2) +
    stroke("M-1 0Q-4-18 5-39", "#efac5b", 1.7) +
    p("M4-37Q-9-53-19-34Q-9-37 4-37M5-37Q17-56 26-35Q17-39 5-37M6-38Q-7-56 8-56Q14-48 6-38", "#1d7459") +
    p("M6-38Q-16-40-12-21Q-5-33 6-38M5-37Q23-44 23-22Q18-32 5-37M5-36Q-7-25 6-17Q11-28 5-36", "#329852") +
    p("M5-39Q-10-51-19-34Q-6-42 5-39M6-39Q18-53 26-35Q17-45 6-39M7-40Q11-51 3-55Q0-46 7-40", "#89c746") +
    ellipse(4, -35, 3, 3, "#96652f") +
    ellipse(9, -34, 2, 2, "#b67731")
  }</g>`;
}
function parasol(x, y, k = 1) {
  return g(
    x,
    y,
    shadow(4, 1, 10, 4) +
      rect(-1, -14, 2, 14, ink) +
      ellipse(0, -14, 11, 5, sunset) +
      p("M0-20L-9-11L-3-9ZM0-20L3-9L9-11ZM0-20L1-17L11-13Z", sun) +
      ellipse(0, -20, 1, 1, sun),
    k,
  );
}
function solara() {
  return (
    hill(-56, -21, 0.72) +
    hill(-89, -15, 0.45) +
    hill(30, -29, 0.47) +
    p("M-98 12Q-76 47-31 47Q13 55 50 14Q74-7 114 13L121-4L66-32L-22-22Z", "#f7d58f") +
    ellipse(-15, 23, 31, 11, "#fff1c7") +
    ellipse(-15, 24, 27, 8, "#1f98b1") +
    ellipse(-13, 26, 25, 6, "#41d9cd") +
    tower(3, -17, 31, 29, plaster, "#297486") +
    tower(3, -17, 22, 9, plaster, "#368690", 31) +
    tower(-28, -5, 23, 15, plaster, ink) +
    tower(26, -7, 19, 19, plaster, ink) +
    cottage(-56, 0, 0.95) +
    cottage(51, -13, 0.83, bronze) +
    cottage(68, -3, 0.7, bronze) +
    palm(-86, 16, 0.93) +
    palm(-91, 22, 0.68, -1) +
    palm(36, 13, 1.16, -1) +
    palm(96, 1, 0.89) +
    palm(-52, 29, 0.91, -1) +
    palm(108, 7, 0.67) +
    palm(-14, 44, 0.59) +
    parasol(-37, 43, 0.95) +
    parasol(-68, 32, 0.7) +
    parasol(14, 43, 0.94) +
    parasol(70, 10, 0.76) +
    parasol(-1, 48, 0.63) +
    dock(17, 55, 1, 24)
  );
}
function turbine(x, y, k = 1) {
  return g(
    x,
    y,
    shadow(1, 0, 10, 3) +
      p("M-3 0L-1-45H1L3 0Z", sun) +
      g(
        0,
        -44,
        `<g class="ma-spin">${
          repeat(3, (i) => p("M-2 0L-3-19L0-33L2-6L0 1Z", foam, `transform="rotate(${i * 120 + 17})"`)) +
          ellipse(0, 0, 3, 3, ink)
        }</g>`,
      ),
    k,
  );
}
function kite() {
  const array = (x, y) =>
    g(
      x,
      y,
      `<g transform="matrix(1 .45 -.7 .6 0 0)">${
        rect(0, 0, 27, 15, "#344d8c") + stroke("M0 0H27V15H0ZM9 0V15M18 0V15M0 7.5H27", "#9adbe2", 1)
      }</g>`,
    );
  return (
    hill(63, -15, 0.4) +
    hill(-74, -13, 0.45) +
    turbine(72, -23, 0.95) +
    turbine(98, -15, 0.72) +
    turbine(-91, -17, 0.84) +
    apron("M-87 22L-11-18L70 27M-59 38L6 3L93-17") +
    tower(-42, -13, 20, 38, grape, foam) +
    tower(11, -19, 26, 79, glass, "#105e81") +
    tower(11, -19, 18, 13, plaster, ink, 80) +
    rect(10, -134, 2, 22, ink) +
    ellipse(11, -133, 3, 3, sunset) +
    tower(-19, 1, 19, 59, plaster, "#328c98") +
    tower(42, -6, 20, 45, grape, "#f2d78b") +
    tower(6, 20, 21, 31, navy, "#9af7ea") +
    tower(68, 11, 19, 21, plaster, ink) +
    block(-49, 17, 25, 23, 11, plaster) +
    g(
      -49,
      4,
      stroke("M-6 3L0-13L7 3Z", ink, 3) +
        p("M-21-28Q-18 3 10-9Z", "#aececc") +
        p("M-21-28Q7-38 10-9Z", foam) +
        stroke("M-7-18L-12-34M8-12L-12-34", ink, 1.5) +
        ellipse(-12, -34, 2.6, 2.6, sunset),
    ) +
    array(-88, 3) +
    array(-73, 12) +
    array(25, 22) +
    array(51, 34) +
    dock(101, 23) +
    grove([
      [-112, 7, 0.8],
      [-95, 20, 0.5],
      [-55, 36, 0.84],
      [-36, 21, 0.7],
      [-13, 41, 0.82],
      [2, 45, 0.62],
      [72, 27, 0.68],
      [94, 10, 0.89],
      [106, -2, 0.57],
    ])
  );
}
const illustrations = [port, farm, ironvale, solara, kite].map((draw) => draw());

// Each lane is a cubic through open water. Reversing the point list also reverses its controls.
const seaLanes = {
  "01": [375, 261, 333, 249, 390, 209, 327, 193],
  "02": [668, 256, 714, 246, 680, 213, 714, 192],
  "03": [362, 347, 325, 350, 358, 394, 322, 412],
  "04": [674, 349, 711, 354, 680, 396, 728, 418],
  12: [306, 122, 435, 106, 624, 111, 731, 123],
  13: [94, 178, 17, 255, 48, 359, 98, 418],
  24: [950, 181, 1031, 263, 990, 360, 949, 423],
  34: [311, 464, 443, 522, 601, 509, 729, 472],
  14: [315, 149, 458, 93, 663, 147, 704, 267, 726, 332, 666, 359, 763, 422],
  23: [721, 151, 594, 100, 385, 144, 338, 264, 313, 342, 389, 375, 296, 427],
};
const smallLanes = {
  "01": [245, 255, 283, 199, 278, 170, 240, 153],
  "02": [376, 255, 340, 207, 348, 172, 378, 157],
  "03": [181, 333, 112, 343, 142, 388, 103, 419],
  "04": [438, 330, 516, 331, 507, 369, 557, 418],
  12: [214, 115, 254, 83, 354, 79, 403, 115],
  13: [49, 180, -13, 223, 22, 381, 51, 444],
  24: [568, 180, 627, 231, 607, 365, 579, 444],
  34: [220, 498, 253, 567, 370, 566, 405, 498],
  14: [245, 126, 360, 118, 348, 224, 402, 259, 459, 296, 542, 304, 560, 453],
  23: [375, 126, 266, 118, 265, 224, 222, 256, 163, 299, 74, 315, 65, 455],
};
function lane(lanes, a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || !cities[a] || !cities[b] || a === b) return "";
  const key = [a, b].sort().join(""),
    raw = lanes[key];
  if (!raw) return "";
  const points = Array.from({ length: raw.length / 2 }, (_, i) => raw.slice(i * 2, i * 2 + 2).join(" "));
  if (a > b) points.reverse();
  return "M" + points.shift() + "C" + points.join(" ");
}
function vessel(sail, flip = false, k = 1) {
  const body = `<g class="ma-bob">${
    stroke("M-16-2L-37-7M-20 2L-31 1M-15 4L-30 7", "#ddffef", 1.5) +
    p("M-22-6L-7-12L25-7L9 1Z", "#eff0d7") +
    p("M-22-6L8-2L25-7L16 3L8 6L-16 2Z", ink) +
    p("M-16 0L8 4L20 0L16 4L8 7L-15 3Z", sunset) +
    (sail
      ? stroke("M-5-33V-7", ink, 1.8) +
        p("M-4-33Q5-19 16-9L-3-8Z", sun) +
        p("M-7-30L-19-11L-8-10Z", "#ffab4d")
      : rect(-15, -17, 12, 10, sun, 1) +
        rect(-16, -16, 11, 4, slate[0]) +
        rect(-13, -23, 4, 6, sunset) +
        rect(-14, -24, 6, 2, ink) +
        rect(-1, -13, 8, 8, sunset) +
        rect(7, -12, 9, 7, gold) +
        p("M-1-13L4-15L20-14L16-12Z", "#ffe9bb"))
  }</g>`;
  return `<g transform="scale(${flip ? -k : k} ${k})">${shadow(0, 4, 22, 5)}${body}</g>`;
}
// Decorative ships move continuously. A real cargo stays on its reported leg and progress.
function onLane(d, distance, body, run = 0, rotate = false) {
  const progress = Math.min(1, Math.max(0, Number(distance) || 0));
  const animation = run ? `animation:ma-sail ${run}s linear -${(run * progress).toFixed(1)}s infinite` : "";
  return `<g style="offset-path:path('${d}');offset-rotate:${rotate ? "auto" : "0deg"};offset-distance:${(progress * 100).toFixed(2)}%;${animation}">${body}</g>`;
}
function routes(compact, from, to, traffic) {
  const lanes = compact ? smallLanes : seaLanes,
    active = lane(lanes, from, to);
  const ambient = [
    [1, 2, 0.3, 48],
    [0, 3, 0.53, 23],
    [4, 0, 0.52, 32],
    [4, 2, 0.73, 35],
    [3, 4, 0.36, 61],
    [1, 0, 0.36, 29],
  ];
  const waterway = ["01", "02", "03", "04", "12", "13", "24", "34"]
    .map((k) => stroke(lane(lanes, +k[0], +k[1]), foam, 2.2, 'stroke-dasharray="3 8" opacity=".72"'))
    .join("");
  // Multiple shipments can occupy exactly the same place on the shared clock.
  // Coalesce those glyphs and keep decorative traffic off occupied routes.
  const occupied = new Set(),
    positions = new Set();
  const trafficShips = traffic
    .map(({ from: a, to: b, progress }) => {
      const d = lane(lanes, a, b);
      if (!d) return "";
      const leg = [a, b].sort().join("");
      const key = leg + ":" + Math.round((a < b ? progress : 1 - progress) * 6);
      if (positions.has(key)) return "";
      occupied.add(leg);
      positions.add(key);
      const marker =
        ellipse(0, 0, 25, 11, ink, 'opacity=".63"') +
        ellipse(0, 0, 24, 10, "none", `stroke="${gold}" stroke-width="2.5"`);
      return onLane(d, progress, marker + vessel(false, cities[a][0] > cities[b][0], compact ? 0.73 : 0.9));
    })
    .join("");
  const fleet = ambient
    .map(([a, b, offset, duration], i) => {
      if (occupied.has([a, b].sort().join("")) || (a === from && b === to) || (b === from && a === to))
        return "";
      return onLane(
        lane(lanes, a, b),
        offset,
        vessel(i % 3 === 0, cities[a][0] > cities[b][0], compact ? 0.55 : i % 3 === 0 ? 0.89 : 0.67),
        duration,
      );
    })
    .join("");
  const highlight = active
    ? stroke(active, "#105477", 8, 'opacity=".58"') +
      stroke(active, "#ffcd51", 4.5, 'stroke-dasharray="10 8" class="ma-route"') +
      onLane(
        active,
        0.72,
        `<g transform="scale(.8)">${ellipse(0, 0, 12, 12, ink)}${p("M-5-7L6 0L-5 7Z", gold)}</g>`,
        0,
        true,
      )
    : "";
  return waterway + highlight + fleet + trafficShips;
}
function rock(x, y, k = 1) {
  return g(
    x,
    y,
    ellipse(0, 3, 26, 9, "#63ccc1") +
      ellipse(0, 4, 20, 5, foam) +
      p("M-18 2L-10-9L-5-6L0-14L10-9L18 3L4 7Z", "#799c8a") +
      p("M-2-11L0-14L10-9L18 3L4 7L8-4ZM-11-6L-5-6L-1 5L-9 3Z", "#486567") +
      p("M-18 2L-10-9L-5-6L-11-3L-11 3ZM0-14L4-10L-3 2L-9 1Z", "#abc3a1"),
    k,
  );
}
function cloud(x, y, k) {
  return g(
    x,
    y,
    `<g class="ma-glide">${
      ellipse(0, 36, 43, 10, "#1f747e", 'opacity=".18"') +
      p("M-48 0Q-51-11-31-13Q-22-31-7-22Q9-43 26-13Q51-13 49 0Q29 13-5 9Q-38 12-48 0Z", "#d6f2ef") +
      p("M-48-2Q-51-12-33-15Q-24-33-7-23Q11-45 27-15Q48-16 48-3Q19 7 8 1Q-17 9-48-2Z", "#ffffeb")
    }</g>`,
    k,
  );
}
function sea(id, compact) {
  const w = compact ? 620 : 1050,
    h = compact ? 640 : 600;
  const layout = compact
    ? [
        [23, 229, 0.8],
        [398, 32, 0.63],
        [590, 258, 0.62],
        [41, 402, 0.57],
        [550, 393, 0.59],
        [278, 598, 0.6],
      ]
    : [
        [8, 95, 0.89],
        [87, 255, 0.57],
        [348, 42, 0.56],
        [640, 44, 0.86],
        [799, 284, 0.67],
        [903, 323, 0.75],
        [414, 540, 0.58],
        [568, 561, 0.98],
        [317, 302, 0.64],
        [728, 359, 0.62],
        [64, 568, 0.63],
        [616, 147, 0.49],
      ];
  const currentColor = "#b2eade";
  const pattern = stroke(
    repeat(209, (i) => {
      const x = (i * 137 + i * i * 23 + 17) % w,
        y = (i * 79 + i * i * 17 + 11) % h;
      const n = i % 3;
      return `M${x} ${y}${n === 0 ? "q3 3 6 0q3 3 6 0" : n === 1 ? "h6m4 0h2" : "h11"}`;
    }),
    currentColor,
    1.55,
    'opacity=".4"',
  );
  const shallows = (compact ? smallCities : cities)
    .map(([x, y]) => ellipse(x, y + 6, compact ? 172 : 250, compact ? 112 : 157, `url(#${id}-shelf)`))
    .join("");
  const water =
    rect(0, 0, w, h, `url(#${id}-sea)`) +
    shallows +
    rect(0, 0, w, h, `url(#${id}-net)`) +
    `<g opacity=".11">${repeat(10, (i) => stroke(`M-80 ${80 + i * 51}q160-80 290-53t350 8t320-33t340 25`, foam, 1.25))}</g>` +
    pattern;
  const details = compact
    ? compass(309, 52, 0.79)
    : compass(526, 61, 0.91) +
      cloud(385, 161, 0.71) +
      cloud(706, 64, 0.56) +
      cloud(201, 317, 0.64) +
      cloud(717, 542, 0.88) +
      cloud(907, 291, 0.5) +
      cloud(50, 37, 0.93);
  const gulls = (x, y, k) => g(x, y, fly("M-22-3Q-12-7-8 0Q-6-9 5-11M6 8Q13 4 17 9Q19 1 26 1", "#fafff0"), k);
  return (
    water +
    layout.map((t) => rock(...t)).join("") +
    details +
    (compact
      ? gulls(311, 439, 0.83) + gulls(74, 284, 0.7)
      : gulls(266, 74, 0.85) +
        gulls(597, 184, 0.85) +
        gulls(722, 313, 0.65) +
        gulls(496, 454, 0.68) +
        gulls(106, 339, 0.75) +
        gulls(970, 55, 0.73))
  );
}
function roleIcon(i, x, y) {
  const marks = [
    "M0-4V9M-8 0Q-6 9 0 9Q7 9 8 0M-5-1H5M-9 2L-8 0L-5 2M5 2L8 0L9 2M0-4A3 3 0 1 1 .1-4",
    "M-7 8L6-6M-4 5Q-9-2-1-7L8-9Q9 9-4 5Z",
    "M-9 7L-1-8L3-1L6-5L11 7ZM-5 0L-1 2L2-1",
    "M0-9V-7M6-6L5-5M9 0H7M6 6L5 5M0 9V7M-6 6L-5 5M-9 0H-7M-6-6L-5-5M0-4A4 4 0 1 1-.1-4",
    "M-7 0L0-9L7 0L0 9ZM0 9V-8M-7 0H7",
  ];
  return g(
    x,
    y,
    ellipse(0, 0, 14, 14, ["#147a88", "#267957", "#436785", "#c85232", "#6b5cb2"][i]) +
      stroke(marks[i], foam, 1.9),
  );
}
function plate(i, active, home, owner, destination, compact) {
  const w = [198, 152, 145, 131, 148][i] + (home || owner || destination ? 28 : 0);
  const bg = active ? ink : "#fff9e5",
    fg = active ? "#fff7d9" : ink;
  const extraX = home || owner || destination ? 14 : 0;
  const pin = home
    ? stroke("M-6 9V-9", fg, 2.1) + p("M-5-9L10-6L-5 1Z", active ? gold : sunset)
    : destination
      ? stroke("M-8 0H7M1-7L8 0L1 7", active ? gold : "#c9552e", 3)
      : owner
        ? ellipse(0, 0, 4.7, 4.7, active ? gold : "#158371")
        : "";
  return g(
    0,
    compact ? 87 : 92,
    `<g class="ma-card">${
      rect(-w / 2, -16, w, 42, "#13516b", 13) +
      rect(-w / 2, -19, w, 41, "#39847a", 13) +
      `<rect class="ma-edge" x="${-w / 2}" y="-21" width="${w}" height="41" rx="13" fill="${bg}" stroke="${active ? "#ffdc7a" : "#fffdf1"}" stroke-width="${active ? 3 : 1.7}"/>` +
      roleIcon(i, -w / 2 + 22, 0) +
      `<text text-anchor="middle" x="${17 - extraX}" y="6.6" font-size="20" font-weight="770" fill="${fg}">${names[i]}</text>` +
      g(w / 2 - 20, 0, pin)
    }</g>`,
    compact ? 1.19 : 1,
  );
}
// A second map can exist in a selection dialog. Do not reuse document-global paint IDs.
let serial = 0;
export function portIsland(i) {
  const id = "md-port-" + ++serial;
  return `<svg class="cup-island ma-atlas" aria-hidden="true" viewBox="-181 -162 362 272">
    <defs><path id="${id}-coast-${i}" d="${terrain[i]}"/></defs>
    ${ground(i, false, id)}${illustrations[i]}
  </svg>`;
}

export function atlas({
  home = 0,
  selected = 0,
  source = 0,
  market = 0,
  offices = [],
  traffic = [],
  compact = false,
} = {}) {
  const id = "md-sea-" + ++serial;
  const positions = compact ? smallCities : cities;
  const land = positions
    .map(([x, y], i) => {
      const k = compact ? (i === 0 ? 0.8 : 0.72) : 1;
      const selectedHere = selected === i;
      const roles = [
        i === home ? "Headquarters" : offices.includes(i) ? "Office" : "",
        i === source ? "Production" : "",
        i === market ? "Market" : "",
      ].filter(Boolean);
      return `<g transform="translate(${x} ${y})" class="ma-city" data-city="${i}" role="button" aria-label="${names[i]}" ${roles.length ? `aria-description="${roles.join(", ")}"` : ""} aria-pressed="${selectedHere}" tabindex="0">
   ${g(0, 0, ground(i, selectedHere, id) + illustrations[i], k)}
   ${plate(i, selectedHere, i === home, offices.includes(i), market === i && market !== source, compact)}
  </g>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" class="ma-atlas" viewBox="0 0 ${compact ? "620 640" : "1050 600"}" width="100%" role="group" aria-label="Five trading cities" style="display:block;max-width:100%;font-family:system-ui,-apple-system,sans-serif;user-select:none">
 <defs>
 ${terrain.map((d, i) => `<path id="${id}-coast-${i}" d="${d}"/>`).join("")}
 <linearGradient id="${id}-sea" x1="0" y1="0" x2="1" y2=".84">
 <stop stop-color="#196990"/><stop offset=".32" stop-color="#2399b7"/><stop offset=".67" stop-color="#27a3ad"/><stop offset="1" stop-color="#127d9c"/>
 </linearGradient>
 <radialGradient id="${id}-shelf">
 <stop offset=".36" stop-color="#86eece" stop-opacity=".85"/><stop offset=".68" stop-color="#4cdec8" stop-opacity=".41"/><stop offset="1" stop-color="#4fd5cc" stop-opacity="0"/>
 </radialGradient>
 <pattern id="${id}-net" width="73" height="73" patternUnits="userSpaceOnUse">
 <path d="M73 0H0V73" stroke="#e2fff5" stroke-opacity=".16" fill="none"/>
 </pattern></defs>
 <style>
 .ma-atlas .ma-city{cursor:pointer;outline:none}
 .ma-atlas .ma-city:hover .ma-edge,.ma-atlas .ma-city:focus-visible .ma-edge{stroke:#ffcf50;stroke-width:4}
 .ma-atlas .ma-city:focus-visible .ma-edge{stroke:#102e42;stroke-width:5;filter:drop-shadow(0 0 4px #fff)}
 .ma-atlas .ma-card{transition:transform .16s}
 .ma-atlas .ma-city:hover .ma-card{transform:translateY(-3px)}
 @keyframes ma-spin{to{transform:rotate(360deg)}}
 @keyframes ma-smoke{to{transform:translate(6px,-3px);opacity:.47}}
 @keyframes ma-glide{to{transform:translateX(23px)}}
 @keyframes ma-route{to{stroke-dashoffset:-18}}
 @keyframes ma-sail{from{offset-distance:0%}to{offset-distance:100%}}
 @keyframes ma-bob{to{transform:translateY(1.7px)}}
 @media(prefers-reduced-motion:no-preference){
  .ma-atlas .ma-spin{animation:ma-spin 13s linear infinite}
  .ma-atlas .ma-smoke{animation:ma-smoke 2.8s ease-in-out alternate infinite}
  .ma-atlas .ma-glide{animation:ma-glide 16s ease-in-out alternate infinite}
  .ma-atlas .ma-bob{animation:ma-bob 1.45s ease-in-out alternate infinite}
  .ma-atlas .ma-route{animation:ma-route 1.6s linear infinite}
 }
 @media(prefers-reduced-motion:reduce){.ma-atlas *{animation:none!important;transition:none!important}}
 </style>
 ${sea(id, compact)}${routes(compact, source, market, traffic)}${land}</svg>`;
}
