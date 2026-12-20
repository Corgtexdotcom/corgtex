import * as T from "three";
import { describe, expect, it, vi } from "vitest";
import { createRoads, roadRoute, type RoadTrip } from "./roads";

const from = { x: -8, z: -7.5 };
const to = { x: 0, z: -7.5 };
const trip: RoadTrip = {
  id: "batch", from, to, inbound: true, selected: true, index: 10, fraction: 0.25,
};

describe("Company road routes", () => {
  it("keeps opposite flows in separate lanes on the same bank", () => {
    const east = roadRoute(from, to), west = roadRoute(to, from);
    expect(east.getPoint(0.25).toArray()).toEqual([-6, -2.8]);
    expect(west.getPoint(0.75).toArray()).toEqual([-6, -3.7]);
    expect(east.getLength()).toBe(8);
    expect(west.getLength()).toBe(8);
  });

  it("connects every pair of opposite plots on a bridge at even travel speed", () => {
    for (const a of [-16, -8, 0, 8, 16]) {
      for (const b of [-16, -8, 0, 8, 16]) {
        for (const sign of [-1, 1]) {
          const path = roadRoute({ x: a, z: -7.5 * sign }, { x: b, z: 7.5 * sign });
          const points = path.getSpacedPoints(240);
          expect(points[0].x).toBeCloseTo(a);
          expect(points[240].x).toBeCloseTo(b);
          const span = points.filter(p => Math.abs(p.y) <= 1.85);
          expect(span.length).toBeGreaterThan(0);
          const center = span[0].x + sign * 0.45;
          expect(Math.abs(center)).toBeCloseTo(12);
          expect(span.every(p => Math.abs(p.x + sign * 0.45 - center) < 1e-6)).toBe(true);
          const step = path.getLength() / 240;
          expect(points.slice(1).every((p, i) => Math.abs(p.distanceTo(points[i]) - step) < 0.002)).toBe(true);
        }
      }
    }
  });
});

describe("Company deliveries", () => {
  it("builds the roads without fabricating shipments", () => {
    const { group, anchors } = createRoads([]);
    expect(group.children).toHaveLength(1);
    expect(group.children[0].userData.index).toBeUndefined();
    expect(anchors).toEqual([]);
  });

  it("updates the same pin from the clock including reduced motion and clamps to the route", () => {
    const departedAt = "2026-02-01T12:00:00Z", eta = "2026-02-01T13:00:00Z";
    const { anchors, update } = createRoads([{ ...trip, departedAt, eta }]);
    const anchor = anchors[0];
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-02-01T12:30:00Z"));
    try {
      expect(anchor.x).toBe(-6);
      update(0);
      expect(anchor.x).toBe(-4);
      update(0.03);
      expect(anchors[0]).toBe(anchor);
      expect(anchor.x).toBe(-4);
      clock.mockReturnValue(Date.parse(eta) + 60_000);
      update(0);
      expect(anchor.x).toBe(to.x);
      clock.mockReturnValue(Date.parse(departedAt) - 60_000);
      update(0.03);
      expect(anchor.x).toBe(from.x);
    } finally {
      clock.mockRestore();
    }
  });

  it("uses supplied progress for absent or invalid times", () => {
    const { anchors, update } = createRoads([
      { ...trip, departedAt: "invalid", eta: "2026-01-01" },
      { ...trip, id: "another", from: to, to: from, index: 11, selected: false },
    ]);
    update(1);
    expect(anchors.map(p => p.x)).toEqual([-6, -2]);
  });

  it.each([
    { fractions: [0.5, 0.5, 0.5, 0.5, 0.5], selected: 3 },
    { fractions: [0.125, 0.375, 0.625, 0.875, 0.5], selected: 0 },
  ])("keeps a crowded lane pickable at $fractions while pinning the selected truck", ({ fractions, selected }) => {
    const trips = fractions.map((fraction, i) => ({
      ...trip, index: i + 10, id: String(i), selected: i === selected, fraction,
    }));
    const { anchors, group } = createRoads(trips);
    expect(anchors[selected].x).toBe(from.x + fractions[selected] * (to.x - from.x));
    group.updateMatrixWorld(true);
    anchors.forEach((anchor, i) => {
      expect(anchor.z).toBe(-2.8);
      const ray = new T.Raycaster(anchor, new T.Vector3(0, -1, 0));
      const hits = ray.intersectObject(group, true).map(hit => hit.object.userData.index).filter(Number.isInteger);
      expect(new Set(hits)).toEqual(new Set([trips[i].index]));
    });
  });
});
