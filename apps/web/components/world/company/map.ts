import * as T from "three";
import { model } from "../campus/scene";
import { truckAt, type CompanyScene } from "../company";
import { createLandscape } from "./landscape";
import { createPlot } from "./plots";
import { createRoads } from "./roads";

export function createCompanyMap({ sites }: CompanyScene) {
  const group = new T.Group();
  group.add(createLandscape(sites));
  sites.forEach((site, i) => group.add(createPlot(site, i)));
  const anchors = sites.map(({ x, z }) => z < 0
    ? new T.Vector3(x, 4.2, z - 1.95)
    : new T.Vector3(x, 0.5, z + 3.65));
  let roads: ReturnType<typeof model> | undefined;
  function setTrips(trips: CompanyScene["trips"]) {
    if (roads) {
      group.remove(roads.group);
      roads.dispose();
    }
    const now = Date.now();
    const traffic = createRoads(trips.map(trip => truckAt(trip, now)));
    roads = model(traffic.group, traffic.anchors, traffic.update);
    group.add(roads.group);
    anchors.splice(sites.length, anchors.length, ...roads.anchors);
  }
  // Frame the addresses, excluding the surrounding hills from the fit.
  const extent = Math.max(...sites.map(p => Math.abs(p.x)));
  return { ...model(group, anchors, dt => roads?.update(dt)), setTrips, width: Math.max(17, 2 * extent + 6),
    depth: 26, height: 5 };
}
