import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export const ink = 0x243946, rubber = 0x192b33, steel = 0x71919a, alloy = 0xb4c6c9, paper = 0xfffaf0;
export const teal = 0x13726f, deep = 0x074951, jade = 0x309890, gold = 0xf6a831, yellow = 0xffc444;
export const wood = 0xb7753e, kraft = 0xcf955a, honey = 0xe2ad70, tape = 0xf9d9a4, white = 0xf3f0df;
export const green = 0x7befbd, coral = 0xe95434, blue = 0x4383a1;
export const pi = Math.PI;

type Vec = [number, number, number];
const up = new T.Vector3(0, 1, 0);

// Each stationary bay and each moving part is a single indexed draw. Geometry
// and colors are baked once, so the animation only needs to move rigid parts.
export class Model {
  private readonly colors = new Map<number, T.Color>();
  private readonly geometries = new Map<string, T.BufferGeometry>();
  readonly material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  private readonly results = new Set<T.BufferGeometry>();

  color(hex: number) {
    if (!this.colors.has(hex)) this.colors.set(hex, new T.Color(hex));
    return this.colors.get(hex)!;
  }

  geometry(key: string, create: () => T.BufferGeometry) {
    if (!this.geometries.has(key)) this.geometries.set(key, create());
    return this.geometries.get(key)!;
  }

  part() {
    return new Part(this);
  }

  finish(geometry: T.BufferGeometry) {
    this.results.add(geometry);
    const mesh = new T.Mesh(geometry, this.material);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }

  dispose() {
    for (const source of this.geometries.values()) source.dispose();
    this.geometries.clear();
    for (const geometry of this.results) geometry.dispose();
    this.results.clear();
    this.material.dispose();
  }
}

export class Part {
  private matrix = new T.Matrix4();
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly normals: number[] = [];
  private readonly indices: number[] = [];

  constructor(readonly model: Model) {}

  at(x: number, y: number, z: number, yaw: number, draw: () => void) {
    const parent = this.matrix;
    this.matrix = parent.clone().multiply(new T.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
    draw();
    this.matrix = parent;
  }

  private add(geometry: T.BufferGeometry, color: number, origin: Vec, scale: Vec, rotation: T.Quaternion) {
    const { position, normal } = geometry.attributes;
    const transform = new T.Matrix4().compose(new T.Vector3(...origin), rotation, new T.Vector3(...scale));
    transform.premultiply(this.matrix);
    const normalMatrix = new T.Matrix3().getNormalMatrix(transform);
    const v = new T.Vector3();
    const offset = this.positions.length / 3;
    const { r, g, b } = this.model.color(color);
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(transform);
      this.positions.push(v.x, v.y, v.z);
      v.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
      this.normals.push(v.x, v.y, v.z);
      this.colors.push(r, g, b);
    }
    const count = geometry.index?.count ?? position.count;
    for (let i = 0; i < count; i++) this.indices.push(offset + (geometry.index?.getX(i) ?? i));
  }

  box(c: number, x: number, y: number, z: number, width: number, height: number, depth: number,
    yaw = 0, roll = 0, pitch = 0, bevel = 0) {
    const shape = bevel
      ? this.model.geometry([width, height, depth, bevel].join(":"), () => new RoundedBoxGeometry(width, height, depth, 1, bevel))
      : this.model.geometry("cube", () => new T.BoxGeometry(1, 1, 1));
    this.add(shape, c, [x, y, z], bevel ? [1, 1, 1] : [width, height, depth],
      new T.Quaternion().setFromEuler(new T.Euler(pitch, yaw, roll, "YXZ")));
  }

  oval(c: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, tilt = 0) {
    const shape = this.model.geometry("sphere", () => new T.SphereGeometry(1, 9, 6));
    this.add(shape, c, [x, y, z], [rx, ry, rz], new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), tilt));
  }

  bar(c: number, start: Vec, end: Vec, radius: number, sides = 10) {
    const a = new T.Vector3(...start), b = new T.Vector3(...end);
    const mid = a.clone().lerp(b, 0.5), delta = b.sub(a);
    const shape = this.model.geometry("cylinder" + sides, () => new T.CylinderGeometry(1, 1, 1, sides));
    this.add(shape, c, [mid.x, mid.y, mid.z], [radius, delta.length(), radius],
      new T.Quaternion().setFromUnitVectors(up, delta.normalize()));
  }

  post(c: number, x: number, y: number, z: number, radius: number, height: number, n = 10) {
    this.bar(c, [x, y - height / 2, z], [x, y + height / 2, z], radius, n);
  }

  bake() {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("normal", new T.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute("color", new T.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    return this.model.finish(geometry);
  }
}

export function boxOfParts(p: Part, x: number, y: number, z: number, size: number, color = kraft) {
  const depth = size * 0.8, height = size * 0.76;
  p.box(color, x, y + height / 2, z, size, height, depth);
  p.box(tape, x, y + height + 0.006, z, size * 0.19, 0.012, depth);
  p.box(tape, x, y + height * 0.86, z + depth / 2, size * 0.19, height * 0.29, 0.017);
  p.box(paper, x - size * 0.2, y + height * 0.44, z + depth / 2, size * 0.3, height * 0.32, 0.013);
  for (const dx of [-0.08, -0.01, 0.04]) {
    p.box(ink, x - size * (0.2 + dx), y + height * 0.44, z + depth / 2 + 0.008, size * 0.026, height * 0.19, 0.009);
  }
}

export function pallet(p: Part, x: number, y: number, z: number, width: number, depth: number) {
  for (const side of [-1, 0, 1]) {
    p.box(wood, x + side * (width / 2 - 0.06), y + 0.09, z, 0.12, 0.18, depth);
    p.box(kraft, x, y + 0.034, z + side * (depth / 2 - 0.08), width, 0.065, 0.15);
  }
  for (let i = 0; i < 6; i++) p.box(honey, x, y + 0.192, z + depth * ((i + 0.5) / 6 - 0.5), width, 0.065, depth / 7);
}
