import * as T from "three";
import { assembly, packing, quality, type Machine } from "./equipment";
import { aisle, belt, dock, pitch, shell, trackY, trackZ } from "./floor";
import { Model, alloy, boxOfParts, coral, deep, green, ink, paper, steel } from "./model";

export type FactoryStage = { id?: string; kind?: string; label?: string; name?: string };
export type FactoryLot = {
  id: string;
  stage: number;
  blocked: boolean;
  quantity: number;
  status?: string;
};

function station(stage: FactoryStage, i: number, count: number) {
  switch (stage.kind?.toLowerCase()) {
    case "receiving": return "receiving";
    case "assembly": return "assembly";
    case "quality": return "quality";
    case "packing": return "packing";
    case "dispatch": return "dispatch";
    default:
      if (i === 0) return "receiving";
      if (i === count - 1) return "dispatch";
      return (["assembly", "quality", "packing"] as const)[(i - 1) % 3];
  }
}

function addStation(model: Model, stage: FactoryStage, i: number, count: number) {
  const kind = station(stage, i, count);
  const group = new T.Group();
  const body = model.part();
  let machine: Machine | undefined;
  shell(body, i === 0, i === count - 1);
  belt(body, i === 0, i === count - 1);
  if (kind === "receiving" || kind === "dispatch") dock(body, kind === "dispatch");
  else {
    machine = { assembly, quality, packing }[kind](body);
    // Shadows are cached by the viewport. Only stationary geometry can cast
    // into that map without leaving a stale silhouette behind when it moves.
    machine.base.traverse(object => { object.castShadow = false; });
    group.add(machine.base);
    aisle(body, kind);
  }
  // The lamp at the front of each section mirrors its actual queue.
  const x = kind === "dispatch" ? -1.286 : 1.283, z = trackZ + 0.875;
  body.post(deep, x, 0.134, z, 0.143, 0.244);
  body.post(steel, x, 0.818, z, 0.051, 1.538);
  body.post(ink, x, 1.388, z, 0.152, 0.084);
  body.post(ink, x, 1.793, z, 0.152, 0.082);
  const lamp = model.part();
  lamp.post(paper, x, 1.59, z, 0.146, 0.332);
  const light = lamp.bake();
  light.material = model.material.clone();
  light.material.color.set(alloy);
  group.add(body.bake(), light);
  group.traverse(object => { object.userData.index = i; });
  group.position.x = (i - (count - 1) / 2) * pitch;
  group.name = stage.id || "station-" + i;
  const anchor = new T.Vector3(group.position.x, 0.062, 5.682);
  return { group, machine, light, anchor, kind, clock: 0 };
}

function packageModel(model: Model, hold: boolean) {
  const part = model.part();
  part.box(hold ? coral : deep, 0, 0.058, 0, 1.039, 0.116, 1.014);
  boxOfParts(part, 0, 0.116, 0, 0.918);
  part.box(hold ? coral : green, 0, 0.819, 0, 0.235, 0.043, 0.72);
  part.box(hold ? coral : green, 0, 0.512, 0.38, 0.243, 0.625, 0.048);
  if (hold) {
    part.box(paper, 0, 0.553, 0.411, 0.068, 0.231, 0.023);
    part.box(paper, 0, 0.358, 0.411, 0.069, 0.061, 0.023);
  }
  const carton = part.bake();
  carton.castShadow = false;
  return carton;
}

type Parcel = {
  mesh: T.Mesh;
  from: T.Vector3;
  target: T.Vector3;
  elapsed: number;
  duration: number;
  motion: "arrival" | "transfer" | "dispatch";
};

function isHeld(lot: FactoryLot) {
  return lot.blocked || lot.status === "held";
}

// Leave the inspection arch clear so a stopped carton is visible and pickable.
// Dock positions also account for the delivery vehicles in front of the belt.
function positionOnBelt(kind: string, queue: FactoryLot[], slot: number) {
  if (kind === "quality") {
    if (queue.length === 3) return [-1.89, -0.778, 1.812][slot];
    return slot === 0 ? -1.121 : 1.765;
  }
  if (queue.length === 1) {
    if (kind === "receiving") return 0.418;
    if (kind === "dispatch") return -0.581;
    if (kind === "packing" && isHeld(queue[slot])) return -0.929;
  }
  return (slot - (queue.length - 1) / 2) * 1.214;
}

export function createFactory(stages: readonly FactoryStage[]) {
  const model = new Model();
  const group = new T.Group();
  const stations = stages.map((stage, i) => addStation(model, stage, i, stages.length));
  const anchors = stations.map(stage => stage.anchor);
  for (const stage of stations) group.add(stage.group);
  const carton = packageModel(model, false), hold = packageModel(model, true);
  const parcels = new Map<string, Parcel>();
  const active = new Set<string>();
  let previous: readonly FactoryLot[] | undefined;
  let disposed = false;

  function move(parcel: Parcel, x: number, y: number, z: number, motion: Parcel["motion"] = "transfer") {
    if (parcel.target.x === x && parcel.target.y === y && parcel.target.z === z) return;
    parcel.motion = motion;
    parcel.from.copy(parcel.mesh.position);
    parcel.target.set(x, y, z);
    parcel.elapsed = 0;
    parcel.duration = motion === "arrival" ? 1.1 : Math.min(2.4, parcel.from.distanceTo(parcel.target) / 4.3);
  }

  // Floor capacity is three visible pallets per stage. Preserve held work first.
  // Counts and lot selection come from the full authorized list in the inspector.
  const queues = stations.map(() => [] as FactoryLot[]);
  function update(dt: number, lots: readonly FactoryLot[]) {
    if (disposed) return;
    const seconds = Number.isFinite(dt) && dt > 0 ? dt : 0;
    active.clear();
    for (const queue of queues) queue.length = 0;
    for (const lot of lots) {
      const queue = queues[lot.stage];
      if (!queue) continue;
      if (lot.status === "shipped") {
        const parcel = parcels.get(lot.id);
        if (parcel && stations[lot.stage].kind === "dispatch") {
          move(parcel, stations[lot.stage].group.position.x + 0.873, 1.147, 2.677, "dispatch");
        }
        continue;
      }
      if (lot.status === "rejected" || lot.quantity <= 0) continue;
      if (queue.length < 3) queue.push(lot);
      else if (isHeld(lot)) {
        const slot = queue.findIndex(item => !isHeld(item));
        if (slot >= 0) queue[slot] = lot;
      }
    }
    for (let i = 0; i < stations.length; i++) {
      const stage = stations[i], queue = queues[i];
      const held = queue.some(isHeld);
      stage.light.material.color.set(held ? coral : queue.length ? green : alloy);
      stage.light.material.emissive.set(held ? 0x9d2510 : queue.length ? 0x107454 : 0x000000);
      if (stage.machine && queue.length && !held && seconds > 0) {
        stage.clock += Math.min(seconds, 0.1);
        stage.machine.set(0.5 - 0.5 * Math.cos(stage.clock * 1.753 + 1.53));
      }
      for (let j = 0; j < queue.length; j++) {
        const lot = queue[j];
        const x = stage.group.position.x + positionOnBelt(stage.kind, queue, j);
        active.add(lot.id);
        let parcel = parcels.get(lot.id);
        const appearance = isHeld(lot) ? hold : carton;
        let arrival = false;
        if (!parcel) {
          const mesh = appearance.clone();
          // Unload only a newly received batch. Re-opening the floor or freeing
          // up a display slot for an older batch must not replay the delivery.
          arrival = !!previous && stage.kind === "receiving" && !previous.some(item => item.id === lot.id);
          if (arrival) mesh.position.set(stage.group.position.x - 0.742, 1.877, 2.861);
          else mesh.position.set(x, trackY, trackZ);
          parcel = { mesh, from: mesh.position.clone(), target: mesh.position.clone(),
            elapsed: 0, duration: 0, motion: "transfer" };
          group.add(mesh);
          parcels.set(lot.id, parcel);
        }
        parcel.mesh.userData.index = i;
        parcel.mesh.userData.lotId = lot.id;
        parcel.mesh.geometry = appearance.geometry;
        move(parcel, x, trackY, trackZ, arrival ? "arrival" : "transfer");
      }
    }
    for (const [id, parcel] of parcels) {
      parcel.elapsed = seconds ? parcel.elapsed + seconds : parcel.duration;
      const u = parcel.duration ? Math.min(1, parcel.elapsed / parcel.duration) : 1;
      const t = u * u * (3 - 2 * u);
      parcel.mesh.position.lerpVectors(parcel.from, parcel.target, t);
      if (parcel.motion === "arrival") parcel.mesh.position.y += 2.68 * t * (1 - t);
      if (!active.has(id) && (parcel.motion !== "dispatch" || u === 1)) {
        group.remove(parcel.mesh);
        parcels.delete(id);
      }
    }
    previous = lots;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const station of stations) station.light.material.dispose();
    model.dispose();
    group.clear();
    parcels.clear();
    active.clear();
    queues.length = 0;
    previous = undefined;
  }
  return { group, anchors, width: pitch * stations.length, depth: 12.02, height: 4.01, update, dispose };
}
