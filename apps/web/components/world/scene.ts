import * as T from "three";
import { createCompanyMap } from "./company/map";
import { createCampus, createRoom } from "./campus";
import { createFactory, type FactoryLot } from "./factory";
import type { Scene } from "./model";

export type CameraAction = "left" | "right" | "in" | "out" | "reset";
export type Viewport = {
  move: (action: CameraAction) => void;
  sync: (lots: FactoryLot[], traffic: string) => void;
  dispose: () => void;
};

export function mount(canvas: HTMLCanvasElement, labels: HTMLElement, spec: Scene,
  pick: (index: number, lotId?: string) => void, lost: () => void): Viewport {
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  const scene = new T.Scene();
  const company = spec.type === "company";
  const camera = new T.OrthographicCamera(-16, 16, 10, -10, 0.1, company ? 280 : 180);
  const map = company ? createCompanyMap(spec) : undefined;
  const model = company ? map! : spec.type === "factory" ? createFactory(spec.stages)
    : spec.type === "room" ? createRoom(spec.site, spec.seats) : createCampus(spec.sites);
  const { group, width, depth, height, anchors } = model;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const sky = new T.HemisphereLight(0xeefaff, 0xffe9d6, 1.88);
  const sun = new T.DirectionalLight(0xfff0dd, 2.12);
  const fill = new T.DirectionalLight(0xceefff, 0.57);
  fill.position.set(9, 4, -9);
  sun.position.set(-12, 24, 11);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(1536);
  sun.shadow.bias = -0.00022;
  sun.shadow.normalBias = 0.02;
  const d = Math.max(width, depth) * 0.68 + 2;
  Object.assign(sun.shadow.camera, { left: -d, right: d, bottom: -d, top: d, near: 0.2, far: 76 });
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(group, sky, sun, fill);
  const ray = new T.Raycaster();
  const pointer = new T.Vector2();
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const limit = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const heading = company ? 0.12 : 0.075;
  const pitch = company ? 0.73 : 0.59;
  let w = 1, h = 1, yaw = heading, tilt = pitch, zoom = 1, panX = 0, panY = 0;
  let lots: FactoryLot[] = [];
  let dirty = true, running = true, visible = true, frame = 0, previous = 0;
  let pins = Array.from(labels.children) as HTMLElement[];
  let traffic = "", transit = false, tracing = false;

  function positionPins() {
    const used: { x: number; y: number; half: number }[] = [];
    const columns = company ? Math.ceil(width / 8) : spec.type === "factory" ? pins.length : spec.type === "campus" ? Math.ceil(pins.length / (pins.length <= 3 ? 1 : 2)) : Math.min(3, pins.length);
    const maxWidth = limit(w * (company ? 0.93 : 0.87) * zoom / columns, 55, 166);
    for (const pin of pins) pin.style.maxWidth = maxWidth + "px";
    const dimensions = pins.map(pin => pin.offsetWidth / 2);
    anchors.forEach((point, i) => {
      const projected = point.clone().project(camera);
      const pin = pins[i];
      const half = dimensions[i];
      const px = (1 + projected.x) * w / 2;
      const lift = company && w < 555 && i < spec.sites.length ? Math.sign(point.z) * 16 : 0;
      const py = (1 - projected.y) * h / 2 + lift;
      const x = limit(px, half + 4, w - half - 4);
      let y = py;
      for (const offset of [0, -39, 39, -78, 78, -117, 117]) {
        const candidate = limit(py + offset, company ? 70 : 22, h - (company ? 70 : 24));
        if (!used.some(p => Math.abs(p.y - candidate) < 37 && Math.abs(p.x - x) < half + p.half + (company && w < 555 ? 1 : 5))) {
          y = candidate;
          break;
        }
      }
      const shown = px > 0 && px < w && py > 0 && py < h;
      pin.style.visibility = shown ? "visible" : "hidden";
      if (shown) used.push({ x, y, half });
      pin.style.left = x + "px";
      pin.style.top = y + "px";
      pin.style.setProperty("--offset", (py - y) + "px");
    });
  }

  function fit() {
    const x = Math.cos(yaw), z = Math.sin(yaw);
    const center = company && spec.sites.length && spec.sites.every(p => p.z < 0) ? -4.8 : 0;
    const target = new T.Vector3(-panX * x, 1 + panY, panX * z + center);
    camera.position.set(z * Math.cos(tilt), Math.sin(tilt), x * Math.cos(tilt)).multiplyScalar(company ? 110 : 48).add(target);
    camera.lookAt(target);
    const aspect = w / h;
    const H = company ? Math.min(64, Math.max(width / aspect * 1.095, spec.sites.length < 3 ? 21 : 24) / zoom) :
      Math.max(width / aspect * 1.115, depth * 0.57 + height * 0.85 + 1.4) / zoom;
    Object.assign(camera, { left: -H * aspect / 2, right: H * aspect / 2, top: H / 2, bottom: -H / 2 });
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    positionPins();
    dirty = true;
  }

  function resize() {
    w = Math.max(1, canvas.clientWidth);
    h = Math.max(1, canvas.clientHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.8, 1800 / w));
    renderer.setSize(w, h, false);
    fit();
  }

  let lastPin = 0;
  function render(time: number) {
    if (!running) return;
    frame = requestAnimationFrame(render);
    if (!visible || document.hidden) return;
    const animate = !motion.matches && spec.type !== "campus" && (!company || transit);
    // At route scale a typical journey takes hours. Only repaint at animation
    // speed for the selected route. The office and factory remain interactive.
    const estimateDue = company && transit && motion.matches && time - previous >= 30_000;
    const interval = company && !tracing ? 1000 : 1000 / 30;
    if (!dirty && !estimateDue && (!animate || time - previous < interval)) return;
    const dt = animate && previous ? limit((time - previous) / 1000, 0.001, 0.1) : 0;
    model.update(dt, lots);
    if (company && transit && time - lastPin >= 500) {
      positionPins();
      lastPin = time;
    }
    renderer.render(scene, camera);
    previous = time;
    dirty = false;
  }

  function move(action: CameraAction) {
    if (action === "reset") { zoom = 1; yaw = heading; tilt = pitch; panX = panY = 0; }
    if (action === "left" || action === "right") yaw += action === "left" ? -Math.PI / 8 : Math.PI / 8;
    if (action === "in" || action === "out") zoom = limit(zoom * (action === "in" ? 1.28 : 1 / 1.28), 0.65, 4);
    fit();
  }

  const fingers = new Map<number, T.Vector2>();
  const distance = () => {
    const [a, b] = fingers.values();
    return a && b ? a.distanceTo(b) : 0;
  };
  let travel = 0;
  const events = new AbortController();
  const { signal } = events;
  canvas.addEventListener("pointerdown", e => {
    if (!fingers.size) travel = 0;
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, new T.Vector2(e.clientX, e.clientY));
  }, { signal });
  canvas.addEventListener("pointermove", e => {
    const prev = fingers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    const before = distance();
    prev.set(e.clientX, e.clientY);
    travel += Math.abs(dx) + Math.abs(dy);
    if (before > 0) {
      travel = 10;
      zoom = limit(zoom * distance() / before, 0.65, 4);
    } else if (e.shiftKey || e.buttons === 2 || (zoom > 1.15 && e.pointerType === "touch")) {
      panX = limit(panX + dx * camera.top * 2 / h, -width / 2, width / 2);
      panY = limit(panY + dy * camera.top * 2 / h, -depth / 2, depth / 2);
    } else {
      yaw -= dx * 0.006;
      tilt = limit(tilt + dy * 0.005, company ? 0.51 : 0.25, 1.42);
    }
    fit();
  }, { signal });
  canvas.addEventListener("lostpointercapture", e => fingers.delete(e.pointerId), { signal });
  canvas.addEventListener("pointerup", e => {
    fingers.delete(e.pointerId);
    if (travel > 6 || e.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    pointer.set((e.clientX - rect.left) / w * 2 - 1, 1 - (e.clientY - rect.top) / h * 2);
    ray.setFromCamera(pointer, camera);
    for (const hit of ray.intersectObject(group, true)) {
      for (let node: T.Object3D | null = hit.object; node; node = node.parent) {
        if (Number.isInteger(node.userData.index)) {
          pick(node.userData.index, node.userData.lotId);
          return;
        }
      }
    }
  }, { signal });
  canvas.addEventListener("wheel", e => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    zoom = limit(zoom * Math.exp(-e.deltaY * 0.0015), 0.65, 4);
    fit();
  }, { signal, passive: false });
  canvas.addEventListener("contextmenu", e => e.preventDefault(), { signal });
  canvas.addEventListener("webglcontextlost", lost, { signal });
  const resizeObserver = new ResizeObserver(resize);
  const intersection = new IntersectionObserver(rows => { visible = rows[0].isIntersecting; });
  intersection.observe(canvas);
  resizeObserver.observe(canvas);
  resize();
  frame = requestAnimationFrame(render);
  return {
    move,
    sync(next, nextTraffic) {
      if (company && map) {
        if (traffic === nextTraffic) return;
        traffic = nextTraffic;
        const trips: typeof spec.trips = JSON.parse(traffic);
        map.setTrips(trips);
        transit = trips.length > 0;
        tracing = trips.some(trip => trip.selected);
        pins = Array.from(labels.children) as HTMLElement[];
        positionPins();
      }
      lots = next;
      renderer.shadowMap.needsUpdate = true;
      dirty = true;
    },
    dispose() {
      running = false;
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      intersection.disconnect();
      events.abort();
      model.dispose();
      sun.shadow.dispose();
      renderer.dispose();
    },
  };
}
