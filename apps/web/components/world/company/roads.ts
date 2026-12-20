import * as T from "three";
import { bridgeX, deck, riverRoad, streets, truck } from "./roads-art";

type Point = { x: number; z: number };
export type RoadTrip = {
  id: string;
  from: Point;
  to: Point;
  fraction: number;
  departedAt?: string;
  eta?: string;
  selected: boolean;
  inbound: boolean;
  index: number;
};

const lane = 0.45;
const turn = 0.8;

// Path coordinates are (x, z). Its getPoint() already measures distance
// across all segments, including the two rounded turns at a bridge.
export function roadRoute(from: Point, to: Point) {
  const a = Math.sign(from.z), b = Math.sign(to.z);
  const path = new T.Path();
  if (a === b) {
    const z = a * riverRoad + (Math.sign(to.x - from.x) || 1) * lane;
    path.moveTo(from.x, z);
    path.lineTo(to.x, z);
    return path;
  }
  // The bridge on the side of the endpoints' midpoint minimizes the
  // horizontal travel. Keep to the right in both traffic directions.
  const bridge = bridgeX * Math.sign(from.x + to.x || from.x || 1);
  const x = bridge - b * lane;
  const start = Math.sign(x - from.x), end = Math.sign(to.x - x);
  const z0 = a * riverRoad + start * lane, z1 = b * riverRoad + end * lane;
  path.moveTo(from.x, z0);
  path.lineTo(x - start * turn, z0);
  path.quadraticCurveTo(x, z0, x, z0 + b * turn);
  path.lineTo(x, z1 - b * turn);
  path.quadraticCurveTo(x, z1, x + end * turn, z1);
  path.lineTo(to.x, z1);
  return path;
}

// Extend the selected route to both plot entrances. These short links
// are wayfinding cues only. Vehicles stay on the road.
function highlight(path: T.Path, { from, to, inbound }: RoadTrip) {
  const home = (p: Point) => new T.Vector2(p.x, p.z - Math.sign(p.z) * 2.72);
  const points = path.getSpacedPoints(Math.max(1, Math.ceil(path.getLength() * 5)));
  const entrance = (p: Point, corner: T.Vector2, next: T.Vector2) =>
    new T.QuadraticBezierCurve(corner.clone().lerp(home(p), 0.18), corner, next).getPoints(6);
  const start = entrance(from, points[0], points[1]);
  const end = entrance(to, points[points.length - 1], points[points.length - 2]);
  const ribbon = [home(from), ...start, ...points.slice(2, -2), ...end.reverse(), home(to)];
  const group = new T.Group();
  function add(vertices: number[], indices: number[], color: number) {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    const paint = new T.MeshBasicMaterial({ color, side: T.DoubleSide });
    group.add(new T.Mesh(geometry, paint));
    return paint;
  }
  function stripe(width: number, y: number, color: number) {
    const vertices: number[] = [], indices: number[] = [];
    ribbon.forEach((p, i) => {
      const dir = new T.Vector2().subVectors(ribbon[i + 1] ?? p, ribbon[i - 1] ?? p).normalize();
      const dx = dir.y * width / 2, dz = -dir.x * width / 2;
      vertices.push(p.x + dx, y, p.y + dz, p.x - dx, y, p.y - dz);
      const j = 2 * i;
      if (i) indices.push(j - 2, j - 1, j, j, j - 1, j + 1);
    });
    return add(vertices, indices, color);
  }
  stripe(0.37, 0.107, inbound ? 0x86441b : 0x005652);
  const paint = stripe(0.213, 0.114, inbound ? 0xffc344 : 0x45efcf);
  // Anchor arrows to the street grid so shared stretches of selected
  // routes keep a single, evenly spaced set of directions.
  const vertices: number[] = [], indices: number[] = [];
  function arrow(p: T.Vector2, dir: T.Vector2) {
    const j = vertices.length / 3;
    for (const [x, z] of [[-0.24, -0.26], [0.19, 0], [-0.24, 0.26], [-0.065, 0]]) {
      vertices.push(p.x + x * dir.x - z * dir.y, 0.124, p.y + x * dir.y + z * dir.x);
    }
    indices.push(j, j + 1, j + 3, j + 3, j + 1, j + 2);
  }
  for (const curve of path.curves) {
    if (!(curve instanceof T.LineCurve)) continue;
    const dir = curve.getTangent(0);
    if (dir.y) {
      arrow(new T.Vector2(curve.v1.x, 0), dir);
    } else {
      const low = Math.min(curve.v1.x, curve.v2.x), high = Math.max(curve.v1.x, curve.v2.x);
      for (let x = 4 * Math.ceil((low - 2) / 4) + 2; x < high; x += 4) {
        arrow(new T.Vector2(x, curve.v1.y), dir);
      }
    }
  }
  add(vertices, indices, 0xfffbe7);
  const base = paint.color.clone();
  const light = new T.Color(0xfff8d7);
  let elapsed = 0;
  function update(dt: number) {
    elapsed += dt;
    paint.color.lerpColors(base, light, (1 - Math.cos(2.3 * elapsed)) * 0.17);
  }
  return { group, update };
}

type Pose = { position: T.Vector2; heading: T.Vector2 };

// Separate coincident estimates on the same lane without moving an
// oncoming vehicle across the center line. Test both rotated footprints.
function overlaps(a: Pose, b: Pose, scale: number) {
  const delta = new T.Vector2().subVectors(a.position, b.position);
  const cos = Math.abs(a.heading.dot(b.heading)), sin = Math.abs(a.heading.cross(b.heading));
  const length = scale * (1.1 * (1 + cos) + 0.447 * sin);
  const width = scale * (0.447 * (1 + cos) + 1.1 * sin);
  return Math.abs(delta.dot(a.heading)) < length && Math.abs(delta.dot(b.heading)) < length
    && Math.abs(delta.cross(a.heading)) < width && Math.abs(delta.cross(b.heading)) < width;
}

function at(path: T.Path, fraction: number): Pose {
  return { position: path.getPoint(fraction), heading: path.getTangent(fraction) };
}

function slot(path: T.Path, desired: number, previous: Pose[], scale: number) {
  const length = path.getLength();
  for (let offset = 0; offset < length + 0.25; offset += 0.25) {
    for (const distance of offset ? [-offset, offset] : [0]) {
      const fraction = length ? T.MathUtils.clamp(desired + distance / length, 0, 1) : 0;
      const pose = at(path, fraction);
      if (!previous.some(other => overlaps(pose, other, scale))) return pose;
    }
  }
}

export function createRoads(trips: readonly RoadTrip[]) {
  const group = new T.Group();
  group.add(streets());
  const anchors = trips.map(() => new T.Vector3());
  const highlighted = new Set<string>();
  const vehicles = trips.map((trip, i) => {
    const path = roadRoute(trip.from, trip.to);
    const mesh = truck(trip.inbound, trip.index);
    const key = [trip.from.x, trip.from.z, trip.to.x, trip.to.z, trip.inbound].join("/");
    const route = trip.selected && !highlighted.has(key) ? highlight(path, trip) : undefined;
    if (route) {
      // A selected factory can have several routes crossing one junction.
      route.group.position.y = highlighted.size * 0.0025;
      highlighted.add(key);
      group.add(route.group);
    }
    group.add(mesh);
    const departure = Date.parse(trip.departedAt ?? "");
    const duration = Date.parse(trip.eta ?? "") - departure;
    return { trip, path, mesh, route, departure, duration, anchor: anchors[i] };
  });
  // A single selected truck always gets its exact estimated position.
  vehicles.sort((a, b) => Number(b.trip.selected) - Number(a.trip.selected) || a.trip.id.localeCompare(b.trip.id));
  function layout(now?: number) {
    // Compact a convoy only if there isn't room at full size.
    const smallest = 0.35;
    for (const scale of [1, 0.82, 0.65, 0.5, smallest]) {
      const placed: Pose[] = [];
      for (const { trip, mesh, path, anchor, departure, duration } of vehicles) {
        const progress = now !== undefined && duration > 0 ? (now - departure) / duration : trip.fraction;
        const fraction = T.MathUtils.clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
        const available = slot(path, fraction, placed, scale);
        if (!available && scale > smallest) break;
        // Even for a degenerate route, never leave a truck at the origin.
        const pose = available ?? at(path, fraction);
        placed.push(pose);
        mesh.scale.setScalar(scale);
        mesh.position.set(pose.position.x, deck + 0.015, pose.position.y);
        mesh.rotation.y = -Math.atan2(pose.heading.y, pose.heading.x);
        anchor.copy(mesh.position).y += 1.28 * scale;
      }
      if (placed.length === vehicles.length) break;
    }
  }
  layout();
  const moving = vehicles.some(v => v.duration > 0);
  function update(dt: number) {
    // Reduced motion still needs fresh estimates. Only the route pulse
    // depends on animation time.
    if (moving) layout(Date.now());
    if (!(dt > 0)) return;
    for (const v of vehicles) v.route?.update(dt);
  }
  return { group, anchors, update };
}
