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
const change = { ...request, batchId: z.uuid(), version: z.int().positive().max(2_147_483_646) };
export const worldOperationCommand = z.discriminatedUnion("kind", [
  z.strictObject({ ...request, kind: z.literal("createFlow"), title: text(100), ...flowDefinition.shape }),
  z.strictObject({ ...request, kind: z.literal("receive"), flowId: z.uuid(), label: text(100), supplier: text(120), units: quantity }),
  z.strictObject({ ...change, kind: z.literal("advance"), units: quantity }),
  z.strictObject({ ...change, kind: z.literal("hold"), question: text(400) }),
  z.strictObject({ ...change, kind: z.literal("resolve"), decision: z.enum(["release", "rework", "reject"]), note: text(400) }),
]);
export const batchState = z.strictObject({
  supplier: text(120),
  stage: z.int().min(0).max(7),
  received: quantity, units: quantity.or(z.literal(0)), scrap: quantity.or(z.literal(0)),
  reworks: z.int().nonnegative(),
  status: z.enum(["active", "held", "shipped", "rejected"]),
  question: text(400).nullable(),
  proposedUnits: quantity.nullable(),
}).refine(v =>
  v.units + v.scrap === v.received &&
  (v.units === 0) === (v.status === "rejected") &&
  (v.status === "held") === (v.question !== null) &&
  (v.proposedUnits === null || (v.status === "held" && v.proposedUnits <= v.units)),
);

export type WorldOperationCommand = z.infer<typeof worldOperationCommand>;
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
export type WorldBatch = WorldBatchState & {
  id: string; flowId: string; label: string; version: number; canAct: boolean;
  events: { version: number; summary: string; at: string }[];
};
export type WorldOperations = {
  canCreate: boolean; flows: WorldFlow[]; batches: WorldBatch[];
  hasMoreFlows: boolean; hasMoreBatches: boolean; hasMore: boolean;
};

type Movement = Exclude<WorldOperationCommand, { kind: "createFlow" }>;
type Transition = { state: WorldBatchState; summary: string };

export function nextWorldBatch(
  flow: Definition,
  old: WorldBatchState | null,
  move: Movement,
): Transition {
  if (move.kind === "receive") {
    invariant(old === null, 409, "INVALID_STATE", "A batch can only be received once.");
    invariant(quantity.safeParse(move.units).success, 400, "INVALID_INPUT", "Enter a positive whole quantity.");
    return {
      state: {
        supplier: move.supplier, received: move.units, stage: 0, units: move.units, scrap: 0, reworks: 0,
        status: "active", question: null, proposedUnits: null,
      },
      summary: `Received ${move.units} ${flow.unit} from ${move.supplier} at ${flow.stages[0].name}.`,
    };
  }

  invariant(old && (old.status === "active" || old.status === "held"),
    409, "INVALID_STATE", "This batch is closed or unavailable.");
  const stage = flow.stages[old.stage];
  invariant(stage, 409, "INVALID_STATE", "Batch stage unavailable.");
  const clear = { ...old, status: "active" as const, question: null, proposedUnits: null };
  const advance = (units: number, approval = ""): Transition => {
    const scrap = old.units - units;
    const next = flow.stages[old.stage + 1];
    const movement = next ? `Moved ${units} ${flow.unit} to ${next.name}.`
      : flow.finish === "complete" ? `Completed ${units} ${flow.unit}.` : `Shipped ${units} ${flow.unit} of ${flow.output}.`;
    return {
      state: {
        ...clear, units, scrap: old.scrap + scrap,
        stage: next ? old.stage + 1 : old.stage, status: next ? "active" : "shipped",
      },
      summary: `${stage.name}. ${movement}${scrap ? ` Recorded ${scrap} lost.` : ""}${approval}`,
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
        summary: `Sent ${old.units} ${flow.unit} to ${flow.stages[target].name} for rework. ${move.note}`,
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
  if (move.units * 10_000 < old.units * Math.round(limit * 100)) {
    const question = `${stage.name} reported ${move.units} of ${old.units} ${flow.unit}, below the ${limit}% minimum. Accept the loss, rework or reject the batch?`;
    return {
      state: { ...old, status: "held", question, proposedUnits: move.units },
      summary: `Yield check put this batch on hold. ${question}`,
    };
  }
  return advance(move.units);
}
