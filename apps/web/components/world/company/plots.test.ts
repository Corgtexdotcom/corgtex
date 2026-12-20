import { Box3, Mesh, Raycaster, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { createPlot } from "./plots";

describe("Company map parcels", () => {
  it.each([
    ["office", "Receiving"], ["office", "Assembly"], ["office", "Quality"],
    ["office", "Design"], ["office", "Dispatch"], ["office", "Research"],
    ["supplier", "North Mill"], ["supplier", "West Forge"], ["customer", "River Market"],
    ["factory", "Production"], ["service", "Studio"], ["district", "Engineering"], ["commons", "Commons"],
  ])("keeps the %s %s inside its parcel and its approaches selectable", (kind, name) => {
    const x = -16, z = 7.25;
    const group = createPlot({ id: name, kind, name, x, z, active: false }, 4);
    const bounds = new Box3().setFromObject(group);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.min.x).toBeGreaterThanOrEqual(x - 3.43);
    expect(bounds.max.x).toBeLessThanOrEqual(x + 3.43);
    expect(bounds.min.z).toBeGreaterThanOrEqual(z - 2.85);
    expect(bounds.max.z).toBeLessThanOrEqual(z + 2.85);
    expect(group.children).toHaveLength(1);
    expect(group.children[0]).toBeInstanceOf(Mesh);
    for (const dz of [-2.7, 0, 2.7]) {
      const ray = new Raycaster(new Vector3(x, 10, z + dz), new Vector3(0, -1, 0));
      expect(ray.intersectObject(group)[0].object.userData.index).toBe(4);
    }
  });
});
