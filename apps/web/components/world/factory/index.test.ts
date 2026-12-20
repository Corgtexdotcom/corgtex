import { Box3, type BufferGeometry, type Group, type Material, Mesh, Raycaster, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { createFactory, type FactoryLot } from "./index";

const stages = ["receiving", "assembly", "quality", "packing", "dispatch"].map(kind => ({ kind }));

function lot(id: string, stage: number, status = "active"): FactoryLot {
  return { id, stage, quantity: 12, status, blocked: status === "held" };
}

function cartons(group: Group) {
  return group.children.filter(child => child.userData.lotId);
}

describe("Factory floor", () => {
  it.each([2, 4, 5, 8])("fits %i custom stations with a pickable bay for each stage", count => {
    const factory = createFactory(Array.from({ length: count }, (_, i) => ({ name: "Step " + i })));
    const bounds = new Box3().setFromObject(factory.group);
    expect(bounds.max.x - bounds.min.x).toBeCloseTo(factory.width);
    expect(bounds.max.z - bounds.min.z).toBeLessThanOrEqual(factory.depth);
    expect(bounds.max.y).toBeLessThanOrEqual(factory.height);
    expect(factory.anchors).toHaveLength(count);
    factory.anchors.forEach((point, index) => {
      const ray = new Raycaster(point.clone().setY(10), new Vector3(0, -1, 0));
      expect(ray.intersectObject(factory.group)[0].object.userData.index).toBe(index);
    });
    factory.dispose();
  });

  it("keeps held work visible and selectable ahead of excess active lots", () => {
    const factory = createFactory(stages);
    factory.update(0, [
      lot("a", 2), lot("b", 2), lot("c", 2), lot("d", 2), lot("issue", 2, "held"),
      lot("shipped", 4, "shipped"), lot("scrap", 0, "rejected"), { ...lot("empty", 1), quantity: 0 },
    ]);
    factory.group.updateMatrixWorld(true);
    const visible = cartons(factory.group);
    expect(visible).toHaveLength(3);
    const stopped = visible.find(mesh => mesh.userData.lotId === "issue")!;
    const direction = new Vector3(-3, -19, -30).normalize();
    const origin = stopped.position.clone().setY(1.5).addScaledVector(direction, -40);
    const ray = new Raycaster(origin, direction);
    expect(ray.intersectObject(factory.group)[0].object.userData).toMatchObject({ lotId: "issue", index: 2 });
    factory.dispose();
  });

  it("moves a carton only on a real transition and snaps immediately with reduced motion", () => {
    const factory = createFactory(stages);
    factory.update(0, [lot("batch", 1)]);
    const [carton] = cartons(factory.group);
    const start = carton.position.x;
    factory.update(0.1, [lot("batch", 2)]);
    expect(carton.position.x).toBeGreaterThan(start);
    expect(carton.position.x).toBeLessThan(factory.anchors[1].x + 2.6);
    expect(carton.userData.index).toBe(2);
    factory.update(0, [lot("batch", 4)]);
    expect(carton.position.x).toBeGreaterThan(factory.anchors[4].x - 2.6);
    const dispatched = lot("batch", 4, "shipped");
    const belt = carton.position.z;
    factory.update(0.1, [dispatched]);
    expect(carton.position.z).toBeGreaterThan(belt);
    factory.update(3, [dispatched]);
    expect(cartons(factory.group)).toHaveLength(0);
    factory.dispose();
  });

  it("unloads newly received lots without replaying older deliveries", () => {
    const factory = createFactory(stages);
    const supplied = [lot("a", 0), lot("b", 0), lot("c", 0), lot("d", 0)];
    factory.update(0.1, supplied);
    const belt = cartons(factory.group)[0].position.z;
    factory.update(0.1, supplied.slice(1));
    expect(cartons(factory.group).every(carton => carton.position.z === belt)).toBe(true);
    const next = [lot("new", 0), ...supplied.slice(2)];
    factory.update(0.1, next);
    const incoming = cartons(factory.group).find(mesh => mesh.userData.lotId === "new")!;
    expect(incoming.position.z).toBeGreaterThan(belt);
    factory.update(1.2, next);
    expect(incoming.position.z).toBeCloseTo(belt);
    factory.dispose();
  });

  it("stops the assembly arm when a lot is held and resumes on release", () => {
    const factory = createFactory(stages);
    const pose = () => {
      factory.group.updateMatrixWorld(true);
      const joints: number[] = [];
      factory.group.traverse(child => {
        if (child instanceof Mesh && child.userData.index === 1 && !child.userData.lotId) {
          joints.push(...child.matrixWorld.elements);
        }
      });
      return joints;
    };
    factory.update(0, [lot("batch", 1)]);
    const idle = pose();
    factory.update(0.1, [lot("batch", 1)]);
    const processing = pose();
    expect(processing).not.toEqual(idle);
    factory.update(0.1, [lot("batch", 1, "held")]);
    expect(pose()).toEqual(processing);
    factory.update(0.1, [lot("batch", 1)]);
    expect(pose()).not.toEqual(processing);
    factory.dispose();
  });

  it("releases shared materials and geometry once when leaving the factory", () => {
    const factory = createFactory(stages);
    factory.update(0, [lot("a", 0), lot("b", 1), lot("c", 2, "held")]);
    const resources = new Set<Material | BufferGeometry>();
    factory.group.traverse(child => {
      if (child instanceof Mesh) {
        resources.add(child.geometry);
        resources.add(child.material);
      }
    });
    let disposals = 0;
    for (const resource of resources) resource.addEventListener("dispose", () => disposals++);
    factory.dispose();
    factory.dispose();
    expect(factory.group.children).toHaveLength(0);
    expect(disposals).toBe(resources.size);
  });
});
