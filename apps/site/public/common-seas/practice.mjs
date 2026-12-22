import { act, advance, found, newWorld, podium, snapshot, winningAlliance } from "./engine.mjs";
import { notes } from "./notes.mjs";

const storageKey = "common-seas.practice.v1";
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const reject = (ok, status, message) => {
  if (!ok) throw Object.assign(new Error(message), { status, known: true });
};
let memory = null;
let memoryOnly = false;
let storageNotice = null;
let queue = Promise.resolve();

function fresh() {
  return { format: 1, revision: 1, turn: 0, me: null, world: newWorld(1), history: [], last: null };
}
function validateSaved(record) {
  if (
    !object(record) ||
    record.format !== 1 ||
    !object(record.world) ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 1 ||
    !Number.isSafeInteger(record.turn) ||
    record.turn < 0 ||
    !Array.isArray(record.history) ||
    record.history.length > 6
  )
    return false;
  const w = record.world;
  if (
    !Number.isSafeInteger(w.season) ||
    w.season < 1 ||
    !Number.isInteger(w.day) ||
    w.day < 1 ||
    w.day > 60 ||
    !Array.isArray(w.firms) ||
    w.firms.length > 100 ||
    !Array.isArray(w.cargo) ||
    !Array.isArray(w.deals) ||
    !Array.isArray(w.news) ||
    (record.me !== null && !w.firms.some((firm) => firm.id === record.me && firm.human))
  )
    return false;
  const view = snapshot(w, record.me);
  return (
    view.firms.every((firm) => Number.isFinite(firm.score) && Number.isFinite(firm.hours)) &&
    (!view.company || Number.isFinite(view.company.cash))
  );
}
function keepInTab() {
  memoryOnly = true;
  storageNotice =
    "Practice works in this tab, but this browser cannot save it. Keep the tab open to keep your progress.";
}
function load() {
  if (memoryOnly) return structuredClone(memory ?? fresh());
  try {
    if (!globalThis.localStorage) {
      keepInTab();
      return structuredClone(memory ?? fresh());
    }
    const raw = globalThis.localStorage.getItem(storageKey);
    if (!raw) return fresh();
    try {
      if (raw.length > 2_000_000) throw new Error("Oversized save");
      const saved = JSON.parse(raw);
      if (!validateSaved(saved)) throw new Error("Invalid save");
      return saved;
    } catch {
      storageNotice =
        "The saved practice world could not be opened. A fresh practice world is ready; starting a company replaces that save.";
      return fresh();
    }
  } catch {
    keepInTab();
    return structuredClone(memory ?? fresh());
  }
}
function save(record) {
  memory = structuredClone(record);
  if (memoryOnly) return;
  try {
    globalThis.localStorage.setItem(storageKey, JSON.stringify(record));
    storageNotice = null;
  } catch {
    keepInTab();
  }
}
function view(record) {
  return {
    season: record.world.season,
    nextAt: null,
    daySeconds: 0,
    now: Date.now(),
    revision: record.revision,
    turn: record.turn,
    me: record.me,
    history: structuredClone(record.history),
    world: snapshot(structuredClone(record.world), record.me),
    ai: "Local simulation",
    shared: false,
    storage: memoryOnly ? "memory" : "device",
    storageNotice,
  };
}
function publicText(value, max) {
  reject(
    typeof value === "string" &&
      value.trim().length >= 2 &&
      value.length <= max &&
      !/[\p{C}<>@/\\:]|www\.|\.\p{L}{2,}|\d{6}/iu.test(value),
    400,
    "Use a short fictional name without links or contact details.",
  );
}
function validateAction(action) {
  reject(object(action) && typeof action.type === "string", 400, "Choose a game action.");
  if (action.type === "found") publicText(action.name, 28);
  if (["found", "line"].includes(action.type)) {
    reject(object(action.line), 400, "Describe a business line.");
    publicText(action.line.idea, 66);
  }
  for (const [key, value] of Object.entries(action)) {
    if (key === "line" && object(value)) {
      reject(
        Object.values(value).every(
          (v) => typeof v === "string" || (typeof v === "number" && Number.isFinite(v)),
        ),
        400,
        "Invalid line.",
      );
    } else {
      reject(
        value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value)),
        400,
        "Invalid action.",
      );
    }
  }
  reject(JSON.stringify(action).length <= 4000, 400, "Keep this game action short.");
}
function execute(route, payload) {
  reject(
    ["state", "action", "advice"].includes(route),
    400,
    "Practice has no live-market access or recovery codes.",
  );
  const record = load();
  if (route === "state") {
    memory = structuredClone(record);
    return view(record);
  }
  reject(object(payload), 400, "Choose a game action.");
  if (route === "advice") {
    reject(
      payload.season === record.world.season,
      409,
      "A new practice season has begun. Refresh the world.",
    );
    reject(record.me, 403, "Start a practice company first.");
    reject(
      [0, 1, 2].includes(payload.role) &&
        typeof payload.question === "string" &&
        payload.question.trim() &&
        payload.question.length <= 500,
      400,
      "Choose a team question.",
    );
    return {
      text: notes(record.world, snapshot(record.world, record.me).company, payload.role, payload.question),
      source: "Team simulation",
    };
  }
  reject(
    typeof payload.requestId === "string" && /^[\w-]{10,80}$/.test(payload.requestId),
    400,
    "Check the request and try again.",
  );
  validateAction(payload.action);
  const intent = JSON.stringify(payload.action);
  if (record.last?.requestId === payload.requestId) {
    reject(
      record.last.intent === intent && record.last.season === payload.season,
      409,
      "This receipt belongs to a different action.",
    );
    return { ...view(record), message: record.last.message };
  }
  reject(payload.season === record.world.season, 409, "A new practice season has begun. Refresh the world.");
  reject(
    payload.turn === record.turn && payload.day === record.world.day,
    409,
    "Your practice company changed. Refresh before acting again.",
  );
  const action = payload.action;
  reject(
    action.type === "found" ? !record.me : !!record.me,
    409,
    "Reload to see the practice company on this device.",
  );
  let message;
  try {
    if (action.type === "found") {
      record.me = found(record.world, action);
      message = "Your practice company is open. Your first buyer is here.";
    } else if (action.type === "advance") {
      advance(record.world);
      message = "Day closed. A new buyer and new market conditions are ready.";
      if (record.world.day > 60) {
        record.history.unshift({
          season: record.world.season,
          podium: podium(record.world),
          alliance: winningAlliance(record.world),
        });
        record.history = record.history.slice(0, 6);
        record.world = newWorld(record.world.season + 1);
        record.me = null;
        message =
          "Season complete! Your results are in Standings. Start a company for the next practice season.";
      }
    } else {
      if (action.type === "respond" && action.decision === "accept") {
        const deal = record.world.deals.find((d) => d.id === action.id);
        reject(deal && deal.price === action.price, 409, "The offer changed. Review the latest price.");
      }
      message = act(record.world, record.me, action);
    }
  } catch (error) {
    if (error.known) throw error;
    throw Object.assign(new Error(error.message || "This practice action could not be completed."), {
      known: true,
      status: 400,
    });
  }
  record.turn = record.me ? record.turn + 1 : 0;
  record.revision++;
  record.last = { requestId: payload.requestId, intent, message, season: payload.season };
  save(record);
  return { ...view(record), message };
}

// Serialize this tab's commands. Every command reloads storage so another tab's
// completed turn is checked before applying a stale action. Nothing calls the network.
export async function practice(route, payload) {
  const result = queue.then(() => execute(route, payload));
  queue = result.catch(() => {});
  return result;
}
