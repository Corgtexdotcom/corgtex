import { Box3, type Material, Mesh, Raycaster, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { createCampus, createRoom, type Model, type Seat } from "./index";

const site = { kind: "circle", id: "__proto__", name: "Assembly & packing", active: true };

function geometry(model: Model) {
  const meshes: Mesh[] = [];
  model.group.updateMatrixWorld(true);
  model.group.traverse((child) => {
    if (child instanceof Mesh) meshes.push(child);
  });
  return meshes;
}

describe("Organization scenes", () => {
  it("keeps all plot sizes in frame and clickable from the default camera", () => {
    const sites = ["office", "delivery", "research", "review", "commons", "proposals", "factory"].map((kind, index) => ({
      ...site,
      id: String(index),
      kind,
    }));
    const direction = new Vector3(0, -19, -30).normalize();
    for (let count = 1; count <= sites.length; count++) {
      const campus = createCampus(sites.slice(0, count));
      expect(campus.anchors).toHaveLength(count);
      const meshes = geometry(campus);
      expect(meshes.length).toBeLessThanOrEqual(count + 1);
      campus.anchors.forEach((point, index) => {
        expect(Math.abs(point.x)).toBeLessThan(campus.width / 2);
        expect(Math.abs(point.z)).toBeLessThan(campus.depth / 2);
        const building = meshes.find((mesh) => mesh.userData.index === index)!;
        const center = new Box3().setFromObject(building).getCenter(new Vector3());
        expect(Math.abs(center.x - point.x)).toBeLessThan(1);
        const ray = new Raycaster(center.addScaledVector(direction, -50), direction);
        expect(ray.intersectObjects(meshes)[0].object.userData.index).toBe(index);
      });
      campus.dispose();
    }
  });

  it("preserves selection indices when actors and tasks arrive interleaved", () => {
    const seats: Seat[] = (["task", "person", "task", "agent", "person", "task"] as const).map((kind, index) => ({
      ...site,
      kind,
      id: String(index),
    }));
    const room = createRoom(site, seats);
    const meshes = geometry(room);
    seats.forEach(({ kind }, index) => {
      const anchor = room.anchors[index];
      expect(anchor.z > 0).toBe(kind === "task");
      const box = new Box3();
      for (const mesh of meshes) {
        if (mesh.userData.index === index) box.expandByObject(mesh);
      }
      expect(box.min.x).toBeLessThan(anchor.x);
      expect(box.max.x).toBeGreaterThan(anchor.x);
      expect(box.getCenter(new Vector3()).z > 0).toBe(kind === "task");
    });
    room.dispose();
  });

  it("animates only running agents and explicit handoffs", () => {
    const room = createRoom(site, [
      { ...site, id: "a", kind: "agent", active: true, working: false },
      { ...site, id: "b", kind: "agent", active: true, working: true },
      { ...site, id: "c", kind: "person", handoff: true },
      { ...site, id: "d", kind: "task" },
    ]);
    const meshes = geometry(room);
    const before = meshes.map((mesh) => mesh.matrixWorld.clone());
    room.update(1 / 60);
    room.group.updateMatrixWorld(true);
    const moving = meshes.filter((mesh, index) => !mesh.matrixWorld.equals(before[index]));
    expect(moving.map((mesh) => mesh.userData.index)).toEqual([1, 2]);
    room.dispose();
  });

  it("shows an empty room without invented people and releases its resources on navigation", () => {
    const room = createRoom(site, []);
    expect(room.anchors).toEqual([]);
    const meshes = geometry(room);
    expect(meshes.length).toBeGreaterThan(0);
    let disposed = 0;
    for (const mesh of meshes) {
      expect(mesh.userData.index).toBeUndefined();
      mesh.geometry.addEventListener("dispose", () => disposed++);
      (mesh.material as Material).addEventListener("dispose", () => disposed++);
    }
    room.dispose();
    room.dispose();
    expect(disposed).toBe(2 * meshes.length);
    expect(room.group.children).toHaveLength(0);
  });
});
