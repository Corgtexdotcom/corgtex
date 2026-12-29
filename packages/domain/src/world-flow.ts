import { z } from "zod";
import { invariant } from "./errors";

// One batch represents one countable unit of measure throughout a route. Moving
// a batch does not create inventory. A proposed loss is not a booked loss until
// it passes the stage rule or an authorized person releases the hold.
const text = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes("\0"));
const id = text(191);
const quantity = z.int().positive().max(1_000_000_000);
const stageSchema = z.strictObject({
  name: text(80), kind: text(40).optional(),
  circleId: id.optional(), roleId: id.optional(),
  minYield: z.number().min(0).max(100).multipleOf(0.01).optional(),
}).refine(stage => !stage.roleId || stage.circleId, "Select the role's circle.");
export const flowDefinition = z.strictObject({
  unit: text(40), output: text(120), stages: z.array(stageSchema).min(1).max(8),
  finish: z.enum(["ship", "complete"]).optional(),
});
const request = { requestId: z.uuid() };
export const worldBatchId = z.uuid();
const change = { ...request, batchId: worldBatchId, version: z.int().positive().max(2_147_483_646) };
const source = { ...request, flowId: z.uuid(), label: text(100), supplier: text(120), units: quantity };
// Store UTC instants at the same precision so ETA order is stable in the map query.
const timestamp = z.iso.datetime().max(32).transform(value => new Date(value).toISOString());
const transit = { eta: timestamp, carrier: text(120).optional() };
const shipment = z.strictObject({ ...transit, destination: text(120) });
const delivery = shipment.extend({
  direction: z.enum(["inbound", "outbound"]), departedAt: timestamp, arrivedAt: timestamp.optional(),
}).refine(trip => trip.eta > trip.departedAt && (!trip.arrivedAt || trip.arrivedAt >= trip.departedAt));

export const worldOperationCommand = z.discriminatedUnion("kind", [
  z.strictObject({ ...request, kind: z.literal("createFlow"), title: text(100), ...flowDefinition.shape }),
  z.strictObject({ ...source, kind: z.literal("receive") }),
  z.strictObject({ ...source, ...transit, kind: z.literal("expect") }),
  z.strictObject({ ...change, kind: z.literal("arrive"), units: quantity.optional() }),
  z.strictObject({ ...change, kind: z.literal("reschedule"), eta: timestamp }),
  z.strictObject({ ...change, kind: z.literal("advance"), units: quantity, delivery: shipment.optional(), note: text(400).optional() }),
  z.strictObject({ ...change, kind: z.literal("hold"), question: text(400) }),
  z.strictObject({ ...change, kind: z.literal("recordDeliveryProof"), note: text(400) }),
  z.strictObject({ ...change, kind: z.literal("recordClientReply"), decision: z.enum(["accepted", "changes", "update"]), note: text(400) }),
  z.strictObject({ ...change, kind: z.literal("resolve"), decision: z.enum(["release", "rework", "reject"]),
    note: text(400), delivery: shipment.optional() }),
]);
export const batchState = z.strictObject({
  supplier: text(120),
  stage: z.int().min(0).max(7),
  received: quantity.or(z.literal(0)), units: quantity.or(z.literal(0)), scrap: quantity.or(z.literal(0)),
  reworks: z.int().nonnegative(),
  status: z.enum(["incoming", "active", "held", "shipped", "rejected"]),
  delivery: delivery.optional(),
  question: text(400).nullable(),
  proposedUnits: quantity.nullable(),
}).refine(v => {
  if (v.status === "incoming") {
    return v.delivery?.direction === "inbound" && !v.delivery.arrivedAt && v.units > 0 && !v.received &&
      !v.scrap && !v.reworks && !v.stage && v.question === null && v.proposedUnits === null;
  }
  if (v.delivery?.direction === "inbound" && !v.delivery.arrivedAt) return false;
  if (v.delivery?.direction === "outbound" && v.status !== "shipped") return false;
  return v.received > 0 && v.units + v.scrap === v.received &&
    (v.units === 0) === (v.status === "rejected") &&
    (v.status === "held") === (v.question !== null) &&
    (v.proposedUnits === null || (v.status === "held" && v.proposedUnits <= v.units));
});

export type WorldOperationCommand = z.infer<typeof worldOperationCommand>;
export type ClientReplyKind = Extract<WorldOperationCommand, { kind: "recordClientReply" }>["decision"];
export type ClientDecision = Exclude<ClientReplyKind, "update">;
export type WorldStage = z.infer<typeof stageSchema>;
type Definition = z.infer<typeof flowDefinition>;
export type WorldFlow = Definition & {
  id: string; title: string; canReceive: boolean;
  totals: {
    received: number; inProgress: number; shipped: number; scrap: number;
    stages: { active: number; held: number; units: number }[];
  };
};
export type WorldBatchState = z.infer<typeof batchState>;
type PartialReceipt = Pick<WorldBatchState, "received" | "status" | "scrap" | "delivery" | "stage" | "units"> & {
  id: string; label: string; at: string; proofRecordedAt?: string;
};
type DeliveryBalance = {
  due: number; shipped: number; scrap: number; delivered: number; inTransit: number;
  nextShipment?: z.infer<typeof shipment> & { id: string; label: string; units: number };
  active: { stage: number; units: number }[];
  holds: { stage: number; units: number; count: number; batchId: string }[];
};
type HeldLot = Pick<WorldBatchState, "stage" | "units"> & {
  id: string; label: string; question: string; proposedUnits?: number;
};
type ReceiptPage = {
  page: number; more: boolean; items: PartialReceipt[]; balance: DeliveryBalance;
  holds: { page: number; pages: number; items: HeldLot[] };
};
export type WorldBatch = WorldBatchState & {
  id: string; flowId: string; label: string; version: number; canAct: boolean;
  // A named dispatch role may revisit a confirmed shipment in Focus. It stays closed.
  canReviewDelivery?: true;
  // The current dispatch role can follow up without reopening a closed lot.
  untrackedDispatchAt?: string;
  // Recording time is shared. The evidence itself stays with the dispatch role.
  proofRecordedAt?: string;
  deliveryProofNote?: string;
  shortages?: { id: string; title: string }[];
  // A World override alone does not put active stock in personal Focus.
  assignedStock?: true;
  stockDecision?: { kind: "release" | "rework"; note: string };
  serviceUpdate?: ServiceUpdate;
  // The time is visible in shared activity. The decision and note stay with the desk.
  clientReplyAt?: string;
  // The change being checked on this resubmission, even without a handoff note.
  requestedChange?: string;
  // The last desk may separately record what the client said after completion.
  serviceResult?: {
    completedAt: string;
    clientReply?: {
      decision: ClientReplyKind; note: string; recordedAt: string; version: number; earlier: number;
      followUps?: WorldBatch["followUps"];
      // Questions and logistical updates leave the last explicit decision in effect.
      priorDecision?: { decision: ClientDecision; version: number };
    };
    correction?: { requested: string; handoff?: string };
    // Omitted when there was no separate final handoff. Null means that move had no note.
    finalHandoff?: string | null;
  };
  // Project the original order, receipt links and dispatch estimate from the ledger.
  expectedUnits?: number;
  sourceBatchId?: string;
  latestReceiptBatchId?: string;
  receipts?: ReceiptPage;
  // Only for a selected split delivery or portion, outside the full receipt ledger.
  sourceDue?: number;
  sourceHolds?: ReceiptPage["holds"] & { units: number };
  dispatchEta?: string;
  // Only on an explicitly selected batch, for this viewer's requested receipt.
  confirmedVersion?: number;
  followUps?: { id: string; title: string; completed: boolean; replyVersions?: number[] }[];
  events: { version: number; summary: string; at: string; receiptBatchId?: string }[];
};
export type WorldOperations = {
  selectedFlowPage?: number;
  canCreate: boolean; flows: WorldFlow[]; batches: WorldBatch[];
  deliveries?: WorldBatch[]; hasMoreDeliveries?: boolean; selectedBatch?: WorldBatch | null;
  hasMoreFlows: boolean; hasMoreBatches: boolean; hasMore: boolean;
};

type Movement = Exclude<WorldOperationCommand, { kind: "createFlow" }>;
type Transition = { state: WorldBatchState; summary: string; portion?: WorldBatchState };

type ServiceUpdate = { kind: "returned" | "handoff"; note: string };

// A rework counter is cumulative. Only the move that opened the current
// stage can tell the person taking over what to change or what was done.
export function serviceUpdate(command: unknown, batchId: string, version: number): ServiceUpdate | undefined {
  const event = worldOperationCommand.safeParse(command);
  if (!event.success) return;
  const move = event.data;
  if ((move.kind !== "advance" && move.kind !== "resolve") || move.batchId !== batchId || move.version + 1 !== version) return;
  if (move.kind === "resolve" && move.decision === "rework") return { kind: "returned", note: move.note };
  if (move.kind === "advance" && move.note) return { kind: "handoff", note: move.note };
}

export function isWorldBatchClosed(state: WorldBatchState) {
  return state.status === "rejected" || (state.status === "shipped" &&
    !(state.delivery?.direction === "outbound" && !state.delivery.arrivedAt));
}

export function nextWorldBatch(
  flow: Definition,
  old: WorldBatchState | null,
  move: Movement,
  now = new Date(),
): Transition {
  // Check freshness only on first execution so a retry after the ETA can
  // still retrieve the original command receipt without changing inventory.
  const future = (eta: string) => {
    invariant(Date.parse(eta) > now.getTime(), 400, "INVALID_INPUT", "Choose an arrival time in the future.");
    return eta;
  };
  if (move.kind === "receive" || move.kind === "expect") {
    invariant(old === null, 409, "INVALID_STATE", "A batch can only be received once.");
    invariant(quantity.safeParse(move.units).success, 400, "INVALID_INPUT", "Enter a positive whole quantity.");
    const start = { supplier: move.supplier, stage: 0, units: move.units, scrap: 0, reworks: 0, question: null, proposedUnits: null };
    const destination = flow.stages[0].name;
    if (move.kind === "expect") {
      invariant(flow.finish !== "complete", 400, "INVALID_INPUT", "Only physical flows can track a delivery.");
      return {
        state: {
          ...start, received: 0, status: "incoming",
          delivery: { direction: "inbound", departedAt: now.toISOString(), eta: future(move.eta), destination,
            ...(move.carrier && { carrier: move.carrier }) },
        },
        summary: `Expected ${move.units} ${flow.unit} from ${move.supplier} at ${destination} by ${move.eta}.`,
      };
    }
    return {
      state: { ...start, received: move.units, status: "active" },
      summary: flow.finish === "complete" && move.units === 1 ? `Request from ${move.supplier} opened at ${destination}.`
        : `Received ${move.units} ${flow.unit} from ${move.supplier} at ${destination}.`,
    };
  }

  if (move.kind === "recordDeliveryProof") {
    invariant(flow.finish !== "complete" && old?.status === "shipped" && old.delivery?.direction !== "outbound"
      && old.stage === flow.stages.length - 1 && flow.stages[old.stage]?.roleId,
    409, "INVALID_STATE", "Only dispatch can document an untracked shipment.");
    // This is an attestation about the entire load, never a new trip or stock movement.
    return { state: old, summary: "Dispatch recorded proof of delivery." };
  }

  if (move.kind === "recordClientReply") {
    invariant(flow.finish === "complete" && old?.status === "shipped" && !old.delivery
      && old.stage === flow.stages.length - 1, 409, "INVALID_STATE", "Complete the service request first.");
    // Public activity records that a reply was logged. Its contents stay at the desk.
    return { state: old, summary: "Client reply recorded." };
  }

  if (move.kind === "arrive" || move.kind === "reschedule") {
    const trip = old?.delivery;
    invariant(flow.finish !== "complete" && old && trip && !trip.arrivedAt &&
      (trip.direction === "inbound" ? old.status === "incoming" && old.stage === 0
        : old.status === "shipped" && old.stage === flow.stages.length - 1),
    409, "INVALID_STATE", "This delivery is no longer in transit.");
    invariant(now.getTime() >= Date.parse(trip.departedAt), 409, "INVALID_STATE", "Check the recorded departure time.");
    if (move.kind === "reschedule") {
      invariant(trip.eta !== move.eta, 400, "INVALID_INPUT", "Choose a different arrival time.");
      return {
        state: { ...old, delivery: { ...trip, eta: future(move.eta) } },
        summary: `Updated arrival at ${trip.destination} from ${trip.eta} to ${move.eta}.`,
      };
    }
    const arrived = { ...trip, arrivedAt: now.toISOString() };
    // Keep the supplier delivery open under its original ID. Only stock
    // physically received can enter a workstation or incur production loss.
    if (move.units !== undefined) {
      invariant(trip.direction === "inbound" && quantity.safeParse(move.units).success && move.units < old.units,
        400, "INVALID_INPUT", "A partial receipt must be less than the amount still due.");
      const remaining = old.units - move.units;
      return {
        state: { ...old, units: remaining },
        portion: { ...old, delivery: arrived, units: move.units, received: move.units, status: "active" },
        summary: `Received ${move.units} of ${old.units} ${flow.unit} from ${old.supplier}. ${remaining} still due.`,
      };
    }
    if (trip.direction === "inbound") return {
      state: { ...old, delivery: arrived, received: old.units, status: "active" },
      summary: `Received ${old.units} ${flow.unit} from ${old.supplier} at ${trip.destination}.`,
    };
    return {
      state: { ...old, delivery: arrived },
      summary: `Confirmed delivery of ${old.units} ${flow.unit} to ${trip.destination}.`,
    };
  }

  invariant(old && (old.status === "active" || old.status === "held"),
    409, "INVALID_STATE", "This batch is closed or unavailable.");
  const stage = flow.stages[old.stage];
  invariant(stage, 409, "INVALID_STATE", "Batch stage unavailable.");
  const service = flow.finish === "complete";
  const outbound = move.kind === "advance" || move.kind === "resolve" ? move.delivery : undefined;
  if (outbound) {
    invariant(flow.finish !== "complete" && old.stage === flow.stages.length - 1 &&
      (move.kind === "advance" || (move.kind === "resolve" && move.decision === "release" && old.proposedUnits !== null)),
    400, "INVALID_INPUT", "Only a final shipment can start a delivery.");
    future(outbound.eta);
  }
  const clear = { ...old, status: "active" as const, question: null, proposedUnits: null };
  const advance = (units: number, approval = ""): Transition => {
    const scrap = old.units - units;
    const next = flow.stages[old.stage + 1];
    const amount = service && old.received === 1 ? "request" : `${units} ${flow.unit}`;
    const movement = next ? `Moved ${amount} to ${next.name}.`
      : service ? `Completed ${amount}.` : `Shipped ${amount} of ${flow.output}.`;
    const route = outbound ? ` Due at ${outbound.destination} by ${outbound.eta}.` : "";
    return {
      state: {
        ...clear, units, scrap: old.scrap + scrap,
        stage: next ? old.stage + 1 : old.stage, status: next ? "active" : "shipped",
        ...(outbound && { delivery: { ...outbound, direction: "outbound" as const, departedAt: now.toISOString() } }),
      },
      summary: `${stage.name}. ${movement}${route}${scrap ? ` Recorded ${scrap} lost.` : ""}${approval}`,
    };
  };

  if (move.kind === "resolve") {
    invariant(old.status === "held", 409, "INVALID_STATE", "Only a held batch needs a resolution.");
    if (move.decision === "reject") {
      return {
        state: { ...clear, status: "rejected", units: 0, scrap: old.received },
        summary: `${stage.name}. Rejected the remaining ${old.units} ${flow.unit}. ${move.note}`,
      };
    }
    if (move.decision === "rework") {
      const target = Math.max(0, old.stage - 1);
      return {
        state: { ...clear, stage: target, reworks: old.reworks + 1 },
        summary: service ? `Changes requested at ${flow.stages[target].name}. ${move.note}`
          : `Sent ${old.units} ${flow.unit} to ${flow.stages[target].name} for rework. ${move.note}`,
      };
    }
    if (old.proposedUnits !== null) return advance(old.proposedUnits, ` Exception approved. ${move.note}`);
    return { state: clear, summary: `${stage.name}. Released the hold. ${move.note}` };
  }

  invariant(old.status === "active", 409, "INVALID_STATE", "Resolve the hold before proceeding.");
  if (move.kind === "hold") {
    return {
      state: { ...old, status: "held", question: move.question },
      summary: `${stage.name}. On hold. ${move.question}`,
    };
  }

  invariant(Number.isSafeInteger(move.units) && move.units >= 1 && move.units <= old.units,
    400, "INVALID_INPUT", "Enter a positive output no larger than the available quantity.");
  const limit = stage.minYield ?? 0;
  // Compare integer basis points so an exact yield never trips a decimal threshold.
  const pause = move.units * 10_000 < old.units * Math.round(limit * 100);
  invariant(!move.note || (service && old.stage + 1 < flow.stages.length && !pause),
    400, "INVALID_INPUT", "Only a handoff to the next service stage can include a note.");
  if (pause) {
    invariant(!outbound, 400, "INVALID_INPUT", "Report the loss for review before starting delivery.");
    const decision = service ? "Accept the loss, request changes or reject the request?" : "Accept the loss, rework or reject the batch?";
    const question = `${stage.name} reported ${move.units} of ${old.units} ${flow.unit}, below the ${limit}% minimum. ${decision}`;
    return {
      state: { ...old, status: "held", question, proposedUnits: move.units },
      summary: service ? `Request on hold. ${question}` : `Yield check put this batch on hold. ${question}`,
    };
  }
  return advance(move.units, move.note ? " " + move.note : "");
}
