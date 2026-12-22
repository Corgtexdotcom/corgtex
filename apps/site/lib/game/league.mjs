import { createHash, randomBytes } from "node:crypto";
import {
  act,
  advance,
  found,
  newWorld,
  podium,
  snapshot,
  winningAlliance,
} from "../../public/common-seas/engine.mjs";
import { transact } from "./persistence.mjs";
import { notes } from "../../public/common-seas/notes.mjs";

const day = 86400000;
const digest = (key) => createHash("sha256").update(key).digest("hex");
const token = () => randomBytes(24).toString("base64url");
export class Rejection extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const requireThat = (ok, status, message) => {
  if (!ok) throw new Rejection(status, message);
};
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function firstSeason(now) {
  return { format: 1, revision: 1, nextAt: now + day, world: newWorld(1), seats: {}, history: [] };
}
function settle(record, now) {
  while (now >= record.nextAt) {
    advance(record.world);
    record.nextAt += day;
    record.revision++;
    if (record.world.day <= 60) continue;
    const w = record.world;
    record.history.unshift({ season: w.season, podium: podium(w), alliance: winningAlliance(w) });
    record.history = record.history.slice(0, 6);
    // No participants could have joined during entirely skipped seasons.
    const skipped = Math.max(0, Math.floor((now - record.nextAt + day) / (day * 60)));
    record.nextAt += skipped * day * 60;
    record.world = newWorld(w.season + skipped + 1);
    record.seats = {};
  }
}

function publicText(value, max) {
  requireThat(
    typeof value === "string" &&
      value.trim().length >= 2 &&
      value.length <= max &&
      !/[\p{C}<>@/\\:]|www\.|\.\p{L}{2,}|\d{6}/iu.test(value),
    400,
    "Use a short fictional name without links or contact details.",
  );
}
function validateAction(action) {
  requireThat(object(action) && typeof action.type === "string", 400, "Choose a game action.");
  if (action.type === "found") publicText(action.name, 28);
  if (["found", "line"].includes(action.type)) {
    requireThat(object(action.line), 400, "Describe a business line.");
    publicText(action.line.idea, 66);
  }
  // Do not persist arbitrary objects in deal ids, line settings or receipts.
  for (const [key, value] of Object.entries(action)) {
    if (key === "line" && object(value)) {
      requireThat(
        Object.values(value).every((v) => ["string", "number"].includes(typeof v)),
        400,
        "Invalid line.",
      );
    } else requireThat(value === null || ["string", "number"].includes(typeof value), 400, "Invalid action.");
  }
}

export function runCommand(record, key, operation, body, now) {
  const w = record.world;
  let seat = record.seats[key];
  const view = () => ({
    season: w.season,
    nextAt: record.nextAt,
    daySeconds: 86400,
    now,
    revision: record.revision,
    turn: seat?.turn ?? 0,
    me: seat?.id ?? null,
    history: record.history,
    world: snapshot(w, seat?.id),
    ai: "Simulation",
    shared: true,
  });
  if (operation === "state") return { data: view() };
  requireThat(object(body) && body.season === w.season, 409, "A new season has begun. Refresh the world.");
  if (operation === "recover") {
    requireThat(!seat, 409, "This browser already runs a company. Use another profile.");
    const code = String(body.code ?? "").trim();
    requireThat(/^[\w-]{32}$/.test(code), 400, "Check your recovery code.");
    const hash = digest(code);
    const previous = Object.keys(record.seats).find((k) => record.seats[k].recovery === hash);
    requireThat(previous, 400, "That code is invalid, used or from another season.");
    seat = record.seats[key] = record.seats[previous];
    delete record.seats[previous];
    delete seat.recovery;
    record.revision++;
    return { data: view(), save: record };
  }
  if (operation === "backup") {
    requireThat(seat, 403, "Start a company first.");
    const code = token();
    seat.recovery = digest(code);
    record.revision++;
    return { save: record, data: { code } };
  }
  if (operation === "advice") {
    requireThat(seat, 403, "Start a company first.");
    requireThat(
      [0, 1, 2].includes(body.role) &&
        typeof body.question === "string" &&
        body.question.trim() &&
        body.question.length <= 500,
      400,
      "Choose a team question.",
    );
    const company = snapshot(w, seat.id).company;
    return { data: { text: notes(w, company, body.role, body.question), source: "Team simulation" } };
  }
  requireThat(
    operation === "action" && typeof body.requestId === "string" && /^[\w-]{10,80}$/.test(body.requestId),
    400,
    "Check the request and try again.",
  );
  const action = body.action;
  validateAction(action);
  const intent = digest(JSON.stringify(action));
  if (seat?.last?.requestId === body.requestId) {
    requireThat(seat.last.intent === intent, 409, "This receipt belongs to a different action.");
    return { data: { ...view(), message: seat.last.message } };
  }
  requireThat(
    body.turn === (seat?.turn ?? 0) && body.day === w.day,
    409,
    "Your company changed. Refresh before acting again.",
  );
  requireThat(action.type === "found" ? !seat : !!seat, 409, "Reload to see the company on this device.");
  let message;
  try {
    if (!seat) {
      const id = found(w, action);
      seat = record.seats[key] = { id, turn: 0 };
      message = "Your first buyer is here.";
    } else {
      if (action.type === "respond" && action.decision === "accept") {
        const deal = w.deals.find((d) => d.id === action.id);
        requireThat(deal && deal.price === action.price, 409, "The offer changed. Review the latest price.");
      }
      message = act(w, seat.id, action);
    }
  } catch (error) {
    if (error instanceof Rejection) throw error;
    if (error.constructor === Error) throw new Rejection(400, error.message);
    throw error;
  }
  seat.turn++;
  seat.last = { requestId: body.requestId, intent, message };
  record.revision++;
  return { save: record, data: { ...view(), message } };
}

export function league(store) {
  return (session, operation, body, clock = Date.now) =>
    transact(
      store,
      (current) => {
        const now = clock();
        const record = current ?? firstSeason(now);
        const changed = !current || now >= record.nextAt;
        if (changed) settle(record, now);
        const result = runCommand(record, digest(session), operation, body, now);
        if (changed) result.save = record;
        return result;
      },
      operation !== "state",
    );
}
