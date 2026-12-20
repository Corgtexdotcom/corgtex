import * as T from "three";

export type Site = { id: string; name: string; kind: string; active: boolean };
export type Seat = {
  id: string;
  name: string;
  kind: "person" | "agent" | "task";
  active: boolean;
  /** An outstanding offer that the viewer is authorized to see. */
  handoff?: boolean;
  /** A running agent may move. A question alone indicates attention. */
  working?: boolean;
};

export type Model = {
  group: T.Group;
  anchors: T.Vector3[];
  width: number;
  depth: number;
  height: number;
  update: (dt: number) => void;
  dispose: () => void;
};

export function seed(id: string) {
  let value = 5381;
  for (let i = 0; i < id.length; i++) {
    value = (31 * value + id.charCodeAt(i)) >>> 0;
  }
  return value;
}

const defaults = ["office", "delivery", "research", "review", "commons", "proposals"] as const;
const types = [...defaults, "depot", "factory"] as const;
export type Building = (typeof types)[number];
export function buildingType(site: Pick<Site, "name" | "id" | "kind">): Building {
  const key = site.kind.toLowerCase();
  const requested = types.find((type) => type === key);
  if (requested) return requested;
  const label = site.name.toLowerCase();
  if (/dispatch|shipping|delivery|support/.test(label)) return "delivery";
  if (/factory|machining|manufactur|production/.test(label)) return "factory";
  if (/receiving|inbound|packing|warehouse|logistics|inventory/.test(label)) return "depot";
  if (/research|development|science|lab\b/.test(label)) return "research";
  if (/review|quality|library|learn|knowledge/.test(label)) return "review";
  if (/proposal|assembly|studio|workshop/.test(label)) return "proposals";
  if (/design|office|finance|sales|marketing/.test(label)) return "office";
  if (/common|gather|shared|community/.test(label)) return "commons";
  // Unrecognized names get a stable visual identity with no inferred permission.
  return defaults[seed(site.id) % defaults.length];
}

// One draw call per pickable object, regardless of the number of architectural
// details. Inputs are created only for this bake and never reach the GPU.
export function bake(source: T.Group, index?: number) {
  source.updateMatrixWorld(true);
  const meshes: T.Mesh<T.BufferGeometry, T.Material & { color: T.Color }>[] = [];
  let vertices = 0;
  let elementCount = 0;
  source.traverse((child) => {
    if (!(child instanceof T.Mesh)) return;
    vertices += child.geometry.attributes.position.count;
    elementCount += child.geometry.index?.count ?? child.geometry.attributes.position.count;
    meshes.push(child);
  });
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const colors = new Float32Array(vertices * 3);
  const elements = vertices > 65535 ? new Uint32Array(elementCount) : new Uint16Array(elementCount);
  const tmp = new T.Vector3();
  const normal = new T.Matrix3();
  let offset = 0;
  let cursor = 0;
  for (const mesh of meshes) {
    const { attributes, index: ids } = mesh.geometry;
    normal.getNormalMatrix(mesh.matrixWorld);
    const n = attributes.position.count;
    for (let i = 0; i < n; i++) {
      const start = (offset + i) * 3;
      tmp.fromBufferAttribute(attributes.position, i).applyMatrix4(mesh.matrixWorld).toArray(positions, start);
      tmp.fromBufferAttribute(attributes.normal, i).applyMatrix3(normal).normalize().toArray(normals, start);
      mesh.material.color.toArray(colors, start);
    }
    for (let i = 0; i < (ids?.count ?? n); i++) {
      elements[cursor++] = offset + (ids ? ids.getX(i) : i);
    }
    offset += n;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.BufferAttribute(positions, 3));
  geo.setAttribute("normal", new T.BufferAttribute(normals, 3));
  geo.setAttribute("color", new T.BufferAttribute(colors, 3));
  geo.setIndex(new T.BufferAttribute(elements, 1));
  geo.computeBoundingSphere();
  const result = new T.Mesh(geo, new T.MeshLambertMaterial({ vertexColors: true }));
  result.receiveShadow = true;
  result.castShadow = true;
  if (index !== undefined) result.userData.index = index;
  return result;
}

export function model(group: T.Group, anchors: T.Vector3[], update: (dt: number) => void): Model {
  const size = new T.Box3().setFromObject(group).getSize(new T.Vector3());
  return {
    group,
    anchors,
    width: size.x,
    depth: size.z,
    height: size.y,
    update,
    dispose() {
      const materials = new Set<T.Material>();
      const geometries = new Set<T.BufferGeometry>();
      group.traverse((child) => {
        if (child instanceof T.Mesh) {
          materials.add(child.material);
          geometries.add(child.geometry);
        }
      });
      for (const geo of geometries) geo.dispose();
      for (const mat of materials) mat.dispose();
      group.clear();
    },
  };
}
