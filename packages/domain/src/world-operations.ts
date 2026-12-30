import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type WorldFlowEvent } from "@prisma/client";
import { z } from "zod";
import { prisma, type AppActor } from "@corgtex/shared";
import { AppError, invariant } from "./errors";
import { retryWorldRead } from "./world-read";
import { activeRoleAssignmentWhere } from "./role-assignment-activity";
import { readableArtifactIds } from "./source-lineage";
import { batchPrefix, openShortages, recentFollowUps, replyFollowUps, replyPrefix, shortagePrefix, taskOrigins } from "./task-origins";
import { readWorldDirectory, requireWorldAccess, worldEnabledForWorkspace } from "./world-directory";
import {
  batchState, flowDefinition, isWorldBatchClosed, nextWorldBatch, serviceUpdate, worldBatchId, worldOperationCommand,
  type ClientDecision, type WorldBatch, type WorldFlow, type WorldOperations, type WorldStage,
} from "./world-flow";

type Tx = Prisma.TransactionClient;
type Viewer = Awaited<ReturnType<typeof requireWorldAccess>>;
const flowLimit = 64;
const batchLimit = 96;
const historyLimit = 8;

type Turn = Pick<WorldFlowEvent, "batchId" | "version" | "createdAt" | "summary" | "command">;
const order = z.object({ kind: z.literal("expect"), units: z.int().positive() });
const portionOrigin = z.object({ kind: z.literal("receivedPortion"), sourceBatchId: worldBatchId });
const partialReceipt = z.object({ kind: z.literal("arrive"), receiptBatchId: worldBatchId });
const dispatch = z.object({ kind: z.enum(["advance", "resolve"]), delivery: z.object({ eta: z.iso.datetime() }) });

// A flow is one shared record. Hiding just part of the route could disclose
// another circle's work or make its controls appear to be unassigned.
async function permissions(
  tx: Tx, actor: AppActor, workspaceId: string, viewer: Viewer,
  stages: WorldStage[], visibleCircles?: Set<string>,
) {
  const ids = [...new Set(stages.flatMap(s => s.circleId && (!visibleCircles || visibleCircles.has(s.circleId))
    ? [s.circleId] : []))];
  const circles = ids.length && viewer.access.circles !== "none"
    ? await readableArtifactIds(actor, workspaceId, "Circle",
      await tx.circle.findMany({ where: { workspaceId, archivedAt: null, id: { in: ids } } }), tx)
    : new Set<string>();
  const roleScope = { archivedAt: null, circleId: { in: [...circles] } };
  // Reading personal receipts needs the actual assignment even for an admin.
  const assignments = (!viewer.admin || visibleCircles !== undefined) && circles.size && viewer.access.roles !== "none"
    ? await tx.roleAssignment.findMany({ where: {
      memberId: viewer.memberId, role: roleScope, ...activeRoleAssignmentWhere(),
    } }) : [];
  const roles = [...new Set([
    ...stages.flatMap(s => s.roleId ? [s.roleId] : []), ...assignments.map(a => a.roleId),
  ])];
  const records = roles.length && circles.size && viewer.access.roles !== "none"
    ? await tx.role.findMany({ where: { ...roleScope, id: { in: roles } } }) : [];
  const visible = records.length ? await readableArtifactIds(actor, workspaceId, "Role", records, tx) : new Set<string>();
  const parent = new Map(records.filter(r => visible.has(r.id)).map(r => [r.id, r.circleId]));
  const permitted = assignments.length
    ? await readableArtifactIds(actor, workspaceId, "RoleAssignment", assignments, tx) : new Set<string>();
  const active = assignments.filter(a => permitted.has(a.id) && parent.has(a.roleId));
  function readable(stage: WorldStage) {
    return (!stage.circleId || circles.has(stage.circleId))
      && (!stage.roleId || parent.get(stage.roleId) === stage.circleId);
  }
  function assigned(stage: WorldStage) {
    if (!stage.circleId) return undefined;
    return active.find(a => (!a.expiresAt || a.expiresAt > new Date())
      && (stage.roleId ? a.roleId === stage.roleId : parent.get(a.roleId) === stage.circleId));
  }
  function canAct(stage: WorldStage) {
    return readable(stage) && (viewer.admin || !!assigned(stage));
  }
  return { readable, canAct, assigned };
}

function parseRecord<T>(result: { success: true; data: T } | { success: false }) {
  invariant(result.success, 409, "INVALID_STATE", "The stored production record needs review.");
  return result.data;
}

// Only the event opening the current version can explain a release or rework.
// Never reuse a previous clearance after the stock moves or goes on hold again.
function stockDecision(batchId: string, version: number, command: unknown) {
  const move = worldOperationCommand.safeParse(command).data;
  if (move?.kind === "resolve" && move.batchId === batchId && move.version + 1 === version && move.decision !== "reject") {
    return { kind: move.decision, note: move.note };
  }
}

type TaskProgress = Pick<WorldBatch, "version" | "units" | "status" | "question"> & {
  stage: string; unit: string;
};
type OrderTotals = Pick<NonNullable<WorldBatch["receipts"]>["balance"], "scrap" | "shipped" | "delivered" | "inTransit">;
type TaskStock = TaskProgress & {
  tracked: boolean; delivered: boolean; decision?: WorldBatch["stockDecision"];
  order?: OrderTotals & { expected: number; received: number; held: number; holdRevision?: string };
};
type TaskService = TaskProgress & Pick<WorldBatch, "canAct" | "proposedUnits" | "serviceUpdate" | "requestedChange" | "clientReplyAt"> & {
  minYield?: number;
  replyVersions?: number[];
};

async function visibleBatchLinks(
  tx: Tx, actor: AppActor, workspaceId: string, ids: string[], replies?: Map<string, number[]>,
) {
  const viewer = await requireWorldAccess(tx, actor, workspaceId);
  if (viewer.access.actions === "none") return [];
  const rows = await tx.worldBatch.findMany({
    where: { workspaceId, id: { in: ids } },
    select: { id: true, version: true, label: true, state: true, flow: { select: { definition: true } } },
    orderBy: { id: "asc" },
  });
  const batches = rows.flatMap(row => {
    const flow = flowDefinition.safeParse(row.flow.definition);
    const state = batchState.safeParse(row.state);
    if (!flow.success || !state.success) return [];
    const current = flow.data.stages[state.data.stage];
    if (!current) return [];
    return [{ id: row.id, label: row.label, version: row.version, state: state.data, flow: flow.data, current }];
  });
  const access = await permissions(tx, actor, workspaceId, viewer, batches.flatMap(b => b.flow.stages));
  return batches.flatMap(({ id, label, version, state, flow, current }) => {
    if (!flow.stages.every(access.readable)) return [];
    const { supplier, delivery, status, units, question, proposedUnits } = state;
    const progress = { version, stage: current.name, units, unit: flow.unit, status, question };
    const service: TaskService | undefined = flow.finish === "complete" ? {
      ...progress, ...(replies?.has(id) && { replyVersions: replies.get(id) }),
      proposedUnits, minYield: current.minYield, canAct: !isWorldBatchClosed(state) && access.canAct(current),
    } : undefined;
    const stock: TaskStock | undefined = service ? undefined : {
      ...progress,
      tracked: delivery?.direction === "outbound", delivered: delivery?.direction === "outbound" && !!delivery.arrivedAt,
    };
    // Partial stock and the final receipt keep their inbound trip. Only the
    // open order's units are still due from the supplier.
    const inbound = delivery?.direction === "inbound" ? {
      carrier: delivery.carrier, due: status === "incoming" ? units : 0, unit: flow.unit,
    } : undefined;
    return [{ id, label, supplier, ...(inbound && { inbound }), ...(stock && { stock }), ...(service && { service }) }];
  });
}

// Only original orders have partial receipt events. A portion linked on
// its own stays local to that lot, even if a sibling is held. Aggregate all
// visible orders together, without pulling questions or receipt pages.
async function taskSources(
  tx: Tx, actor: AppActor, workspaceId: string, ids: string[], replies?: Map<string, number[]>, lock = false,
) {
  const links = await visibleBatchLinks(tx, actor, workspaceId, ids, replies);
  const physical = links.flatMap(({ id, stock }) => stock && stock.version > 1 ? [id] : []);
  if (!physical.length) return links;

  // One query for every linked split order, including its final receipt.
  // Lock the contributing lots on completion, even if none are on hold.
  const totals = await tx.$queryRaw<(OrderTotals & {
    id: string; expected: number; held: number; holds: string | null;
  })[]>`
    WITH portions AS (
      SELECT e."batchId" AS source, e."flowId", e.command->>'receiptBatchId' AS id
      FROM "WorldFlowEvent" e
      WHERE e."workspaceId" = ${workspaceId} AND e."batchId" = ANY(${physical}::text[])
        AND e.command->>'kind' = 'arrive' AND e.command->>'receiptBatchId' IS NOT NULL
    ), lots AS (
      SELECT source, "flowId", id FROM portions
      UNION SELECT source, "flowId", source FROM portions
    )
    SELECT source AS id, MAX(expected) AS expected, SUM(scrap)::int AS scrap,
      COALESCE(SUM(units) FILTER (WHERE status = 'held'), 0)::int AS held,
      string_agg(id || ':' || version, ',' ORDER BY id) FILTER (WHERE status = 'held') AS holds,
      COALESCE(SUM(units) FILTER (WHERE status = 'shipped'), 0)::int AS shipped,
      COALESCE(SUM(units) FILTER (WHERE status = 'shipped' AND delivered), 0)::int AS delivered,
      COALESCE(SUM(units) FILTER (WHERE status = 'shipped' AND NOT delivered), 0)::int AS "inTransit"
    FROM (
      SELECT lots.source, (original.command->>'units')::int AS expected, stock.id, stock.version,
        stock.state->>'status' AS status, (stock.state->>'units')::int AS units,
        (stock.state->>'scrap')::int AS scrap, ${deliveryConfirmation} AS delivered
      FROM lots
      JOIN "WorldFlowEvent" original ON original."workspaceId" = ${workspaceId} AND original."flowId" = lots."flowId"
        AND original."batchId" = lots.source AND original.version = 1 AND original.command->>'kind' = 'expect'
      JOIN "WorldBatch" stock ON stock.id = lots.id
        AND stock."workspaceId" = original."workspaceId" AND stock."flowId" = lots."flowId"
      ${deliveryProofJoin("stock")}
      ${lock ? Prisma.sql`ORDER BY stock.id FOR SHARE OF stock NOWAIT` : Prisma.empty}
    ) stock GROUP BY source`;
  const orders = new Map(totals.map(row => [row.id, row]));
  for (const { id, stock } of links) {
    const order = orders.get(id);
    if (!stock || !order) continue;
    const { expected, held, holds, scrap, shipped, delivered, inTransit } = order;
    const received = expected - (stock.status === "incoming" ? stock.units : 0);
    stock.order = { expected, received, held, scrap, shipped, delivered, inTransit,
      // Two different lots can be held for the same quantity.
      ...(holds && { holdRevision: createHash("sha256").update(holds).digest("hex") }) };
  }
  return links;
}

// Links are ordered by ID. A change of service role can also change which
// instructions the assignee sees without advancing the request itself.
export function batchRevision(links: Awaited<ReturnType<typeof visibleBatchLinks>>) {
  const versions = links.map(({ id, stock, service }) => service
    ? [id, service.version, service.canAct, ...(service.replyVersions ?? [])]
    : stock?.order ? [id, stock.version, stock.order] : [id, stock?.version]);
  return versions.length ? createHash("sha256").update(JSON.stringify(versions)).digest("hex") : undefined;
}

// The caller has locked the assigned Action. Hold its sources through
// completion so a concurrent review cannot slip past the check.
export async function requireTaskBatchRevision(
  tx: Tx, actor: AppActor, workspaceId: string, actionId: string, expected?: string,
  linked?: Awaited<ReturnType<typeof taskOrigins>> | null,
) {
  let current: string | undefined;
  if (worldEnabledForWorkspace(workspaceId)) {
    const origins = linked === undefined ? await taskOrigins(workspaceId, actionId, actor, tx) : linked;
    if (origins?.batches.length) {
      const { batches, replyVersions } = origins;
      // Dispatch can hold the lot while checking workspace access. Completion
      // already holds workspace locks, so never wait on the opposite order.
      try {
        await tx.$queryRaw`SELECT id FROM "WorldBatch"
          WHERE "workspaceId" = ${workspaceId} AND id = ANY(${batches}::text[]) ORDER BY id FOR SHARE NOWAIT`;
        current = batchRevision(await taskSources(tx, actor, workspaceId, batches, replyVersions, true));
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "55P03") {
          throw new AppError(409, "SOURCE_CHANGED", "The linked work is being updated. Check it before completing the task.");
        }
        if (!(error instanceof AppError && [403, 404].includes(error.status))) throw error;
      }
    }
  }
  invariant(expected === current, 409, "SOURCE_CHANGED", "Check the linked work before completing the task.");
}

export async function requireBatchSource(tx: Tx, actor: AppActor, workspaceId: string, batchId: string) {
  invariant(worldBatchId.safeParse(batchId).success, 400, "INVALID_INPUT", "Invalid batch.");
  const visible = await visibleBatchLinks(tx, actor, workspaceId, [batchId]);
  invariant(visible.length, 404, "NOT_FOUND", "Batch unavailable.");
  return batchPrefix + batchId;
}

// An investigation is shared work. It never revises the shipment ledger.
// Called in the serializable publication transaction, including on replay.
export async function requireShortageSource(
  tx: Tx, actor: AppActor, workspaceId: string, batchId: string, shipped: number, sourceId: string,
) {
  const viewer = await requireWorldAccess(tx, actor, workspaceId);
  const batch = await tx.worldBatch.findFirst({
    where: { id: batchId, workspaceId, closed: true },
    select: { state: true, version: true, flowId: true, flow: { select: { definition: true } } },
  });
  invariant(batch && viewer.access.actions !== "none", 404, "NOT_FOUND", "Shipment unavailable.");
  const state = parseRecord(batchState.safeParse(batch.state));
  const flow = parseRecord(flowDefinition.safeParse(batch.flow.definition));
  const stage = flow.stages[state.stage];
  const access = await permissions(tx, actor, workspaceId, { ...viewer, admin: false }, flow.stages);
  invariant(flow.finish !== "complete" && state.status === "shipped" && state.stage === flow.stages.length - 1
    && stage?.roleId && flow.stages.every(access.readable) && access.assigned(stage),
    404, "NOT_FOUND", "Shipment unavailable.");
  const confirmed = state.delivery?.direction === "outbound" ? state.delivery.arrivedAt
    : await tx.worldFlowEvent.findFirst({
      where: { workspaceId, batchId, flowId: batch.flowId, version: batch.version,
        command: { path: ["kind"], equals: "recordDeliveryProof" } },
      select: { id: true },
    });
  invariant(confirmed && state.units === shipped, 409, "SOURCE_CHANGED", "Check the confirmed shipment.");
  const groupId = shortagePrefix + batchId;
  const receipt = await tx.actionCreationSource.findUnique({
    where: { workspaceId_sourceType_sourceId: { workspaceId, sourceType: "WEB_REQUEST", sourceId } },
    select: { id: true },
  });
  // An exact retry must reach createAction's payload and current access checks.
  if (!receipt) {
    const open = await openShortages(tx, actor, workspaceId, [batchId]);
    invariant(!open.has(batchId), 409, "SHORTAGE_OPEN", "Check the open investigation.");
  }
  return groupId;
}

export async function taskBatchLinks(actor: AppActor, workspaceId: string, ids: string[], replies?: Map<string, number[]>) {
  if (!ids.length || !worldEnabledForWorkspace(workspaceId)) return [];
  try {
    return await retryWorldRead(() => prisma.$transaction(async tx => {
      const links = await taskSources(tx, actor, workspaceId, ids, replies);
      const updates = await serviceUpdates(tx, workspaceId, links.flatMap(link => link.service ? [link.id] : []));
      for (const { id, service } of links) {
        const context = updates.get(id);
        if (service && context) Object.assign(service, serviceNotes(context, service.canAct));
      }
      const stockIds = links.flatMap(({ id, stock }) => stock?.status === "active"
        || (stock?.status === "shipped" && !stock.tracked) ? [id] : []);
      if (!stockIds.length) return links;
      const turns = await tx.$queryRaw<Pick<Turn, "batchId" | "command">[]>`
        SELECT e."batchId", e.command FROM "WorldBatch" b JOIN "WorldFlowEvent" e
          ON e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id AND e.version = b.version
        WHERE b."workspaceId" = ${workspaceId} AND b.id = ANY(${stockIds}::text[])
          AND e.command->>'kind' IN ('resolve', 'recordDeliveryProof')`;
      const latest = new Map(turns.map(t => [t.batchId, t.command]));
      for (const { id, stock } of links) {
        if (!stock || !latest.has(id)) continue;
        if (stock.status === "active") stock.decision = stockDecision(id, stock.version, latest.get(id));
        else stock.delivered = worldOperationCommand.safeParse(latest.get(id)).data?.kind === "recordDeliveryProof";
      }
      return links;
    }, { isolationLevel: "RepeatableRead" }));
  } catch (error) {
    if (error instanceof AppError && [403, 404].includes(error.status)) return [];
    throw error;
  }
}

// A pallet or batch can be off the current page. The route balance and station
// indicators must still agree with the ledger for the entire visible route.
async function loadTotals(tx: Tx, workspaceId: string, flows: Map<string, WorldFlow>) {
  if (!flows.size) return;
  const rows = await tx.$queryRaw<{
    flowId: string; stage: number; status: WorldBatch["status"];
    batches: bigint; units: bigint; scrap: bigint;
  }[]>`
    SELECT "flowId", (state->>'stage')::int AS stage, state->>'status' AS status,
      COUNT(*) AS batches, SUM((state->>'units')::int) AS units, SUM((state->>'scrap')::int) AS scrap
    FROM "WorldBatch"
    WHERE "workspaceId" = ${workspaceId} AND "flowId" = ANY(${[...flows.keys()]}::text[])
      AND state->>'status' <> 'incoming'
    GROUP BY 1, 2, 3`;
  for (const row of rows) {
    const totals = flows.get(row.flowId)!.totals;
    const stage = totals.stages[row.stage];
    invariant(stage, 409, "INVALID_STATE", "Batch stage unavailable.");
    totals.received += Number(row.units + row.scrap);
    totals.scrap += Number(row.scrap);
    if (row.status === "shipped") totals.shipped += Number(row.units);
    if (row.status === "active" || row.status === "held") {
      stage[row.status] += Number(row.batches);
      stage.units += Number(row.units);
      totals.inProgress += Number(row.units);
    }
  }
}

// An order can be rescheduled or finish production long after receipt.
// Keep its latest stock link without expanding the eight-event activity feed.
async function restoreReceiptLinks(tx: Tx, workspaceId: string, visible: Map<string, WorldBatch>) {
  const missing: string[] = [];
  for (const batch of visible.values()) {
    if (!batch.expectedUnits) continue;
    const finalOrDue = batch.status === "incoming" ? batch.units : batch.received;
    if (batch.expectedUnits <= finalOrDue) continue;
    const latest = batch.events.slice().reverse().find(event => event.receiptBatchId);
    if (latest) batch.latestReceiptBatchId = latest.receiptBatchId;
    else if (batch.version > historyLimit) missing.push(batch.id);
  }
  if (!missing.length) return;

  // Bound the lookup to admitted orders and follow only same-flow stock.
  const links = await tx.$queryRaw<{ id: string; stockId: string }[]>`
    SELECT b.id, stock.id AS "stockId"
    FROM "WorldBatch" b
    JOIN LATERAL (
      SELECT e.command->>'receiptBatchId' AS id
      FROM "WorldFlowEvent" e
      WHERE e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
        AND e.command->>'kind' = 'arrive' AND e.command->>'receiptBatchId' IS NOT NULL
      ORDER BY e.version DESC LIMIT 1
    ) receipt ON true
    JOIN "WorldBatch" stock ON stock.id = receipt.id AND stock."workspaceId" = b."workspaceId" AND stock."flowId" = b."flowId"
    WHERE b."workspaceId" = ${workspaceId} AND b.id = ANY(${missing}::text[])`;
  for (const { id, stockId } of links) visible.get(id)!.latestReceiptBatchId = stockId;
}

// The original batch carries the remainder, then becomes the final receipt.
// Count it once alongside its portions, regardless of page or destination.
type DeliverySource = Pick<WorldBatch, "id" | "flowId" | "version">;
function deliveryLots(workspaceId: string, source: DeliverySource) {
  return Prisma.sql`
    FROM (
      SELECT e.command->>'receiptBatchId' AS id, e.version
      FROM "WorldFlowEvent" e
      WHERE e."workspaceId" = ${workspaceId} AND e."flowId" = ${source.flowId} AND e."batchId" = ${source.id}
        AND e.version <= ${source.version} AND e.command->>'kind' = 'arrive' AND e.command->>'receiptBatchId' IS NOT NULL
      UNION ALL SELECT ${source.id}::text, ${source.version}::int
    ) receipt
    JOIN "WorldBatch" stock ON stock.id = receipt.id
      AND stock."workspaceId" = ${workspaceId} AND stock."flowId" = ${source.flowId}`;
}

async function nextShipment(tx: Tx, workspaceId: string, source: WorldBatch) {
  const [lot] = await tx.$queryRaw<{ id: string; label: string; state: Prisma.JsonValue }[]>`
    SELECT stock.id, stock.label, stock.state
    ${deliveryLots(workspaceId, source)}
    WHERE state->'delivery'->>'direction' = 'outbound' AND state->'delivery'->>'arrivedAt' IS NULL
    ORDER BY (state->'delivery'->>'eta') COLLATE "C", stock.id LIMIT 1`;
  const { units, delivery } = parseRecord(batchState.safeParse(lot?.state));
  invariant(delivery?.direction === "outbound", 409, "INVALID_STATE", "Shipment unavailable.");
  const { destination, carrier, eta } = delivery;
  return { id: lot.id, label: lot.label, units, destination, carrier, eta };
}

// A supplier arrival never proves customer receipt. An untracked shipment
// needs its own final event. Keep the private note out of shared projections.
export function deliveryProofJoin(alias: "b" | "stock") {
  const lot = alias === "b" ? Prisma.sql`b` : Prisma.sql`stock`;
  return Prisma.sql`LEFT JOIN "WorldFlowEvent" proof ON proof."workspaceId" = ${lot}."workspaceId"
    AND proof."flowId" = ${lot}."flowId" AND proof."batchId" = ${lot}.id AND proof.version = ${lot}.version
    AND proof.command->>'kind' = 'recordDeliveryProof'`;
}

// False means a tracked trip is still on the way. NULL has no tracking or proof.
const deliveryConfirmation = Prisma.sql`CASE
  WHEN stock.state->'delivery'->>'direction' = 'outbound' THEN stock.state->'delivery'->>'arrivedAt' IS NOT NULL
  WHEN proof.id IS NOT NULL THEN true END`;

async function deliveryBalance(tx: Tx, workspaceId: string, source: WorldBatch, flow: WorldFlow) {
  const rows = await tx.$queryRaw<{
    delivered: boolean | null;
    stage: number; status: WorldBatch["status"]; id: string; batches: bigint; units: bigint; scrap: bigint;
  }[]>`
    SELECT (state->>'stage')::int AS stage, state->>'status' AS status,
      ${deliveryConfirmation} AS delivered,
      MIN(stock.id) AS id, COUNT(*) AS batches, SUM((state->>'units')::int) AS units, SUM((state->>'scrap')::int) AS scrap
    ${deliveryLots(workspaceId, source)}
    ${deliveryProofJoin("stock")}
    GROUP BY 1, 2, 3 ORDER BY 1`;
  const balance: NonNullable<WorldBatch["receipts"]>["balance"] = {
    due: 0, shipped: 0, scrap: 0, delivered: 0, inTransit: 0, active: [], holds: [],
  };
  let total = 0;
  for (const row of rows) {
    const { stage, status } = row;
    invariant(flow.stages[stage], 409, "INVALID_STATE", "Batch stage unavailable.");
    const units = Number(row.units);
    total += units + Number(row.scrap);
    balance.scrap += Number(row.scrap);
    if (status === "incoming") balance.due += units;
    if (status === "shipped") {
      balance.shipped += units;
      if (row.delivered === true) balance.delivered += units;
      if (row.delivered === false) balance.inTransit += units;
    }
    if (status === "active") balance.active.push({ stage, units });
    if (status === "held") balance.holds.push({ stage, units, count: Number(row.batches), batchId: row.id });
  }
  invariant(total === source.expectedUnits, 409, "INVALID_STATE", "Check the original delivery quantity.");
  if (balance.inTransit) balance.nextShipment = await nextShipment(tx, workspaceId, source);
  return balance;
}

// A stage total cannot identify which pallet needs a decision. Only load
// questions for this delivery, independently of its chronological receipt page.
async function readHolds(tx: Tx, workspaceId: string, source: DeliverySource, requested: number, total: number) {
  const limit = 3;
  const pages = Math.ceil(total / limit);
  const page = Math.max(1, Math.min(requested, pages));
  if (!total) return { page, pages, items: [] };
  const rows = await tx.$queryRaw<{ id: string; label: string; state: Prisma.JsonValue }[]>`
    SELECT stock.id, stock.label, stock.state
    ${deliveryLots(workspaceId, source)}
    WHERE stock.state->>'status' = 'held'
    ORDER BY receipt.version LIMIT ${limit} OFFSET ${(page - 1) * limit}`;
  const items = rows.map(({ id, label, state }) => {
    const { stage, units, question, proposedUnits } = parseRecord(batchState.safeParse(state));
    invariant(question, 409, "INVALID_STATE", "Hold details unavailable.");
    return { id, label, stage, units, question, ...(proposedUnits !== null && { proposedUnits }) };
  });
  return { page, pages, items };
}

// A child can be in Dispatch while its original order is off both visible pages.
// Follow the recorded source within the admitted flow, never the supplier or label.
async function sourceStock(tx: Tx, workspaceId: string, batch: WorldBatch, page = 1) {
  const source = batch.sourceBatchId ? await tx.worldBatch.findFirst({
    where: { id: batch.sourceBatchId, workspaceId, flowId: batch.flowId },
    select: { id: true, flowId: true, version: true, state: true },
  }) : batch;
  if (!source) return;
  const state = "state" in source ? parseRecord(batchState.safeParse(source.state)) : batch;
  const sourceDue = state.status === "incoming" ? state.units : 0;
  const [held] = await tx.$queryRaw<{ total: bigint; units: bigint | null }[]>`
    SELECT COUNT(*) AS total, SUM((stock.state->>'units')::int) AS units
    ${deliveryLots(workspaceId, source)}
    WHERE stock.state->>'status' = 'held'`;
  if (!held.total) return { sourceDue };
  const holds = await readHolds(tx, workspaceId, source, page, Number(held.total));
  return { sourceDue, sourceHolds: { ...holds, units: Number(held.units) } };
}

// Page the source ledger in arrival order. Later deliveries append to the
// list, and a stock change never moves an earlier receipt to another page.
async function readReceiptPage(tx: Tx, workspaceId: string, source: WorldBatch, flow: WorldFlow, page: number, holdPage = 1) {
  const limit = 6;
  const rows = await tx.$queryRaw<{
    id: string; label: string; state: Prisma.JsonValue; at: Date; proofAt: Date | null;
  }[]>`
    SELECT stock.id, stock.label, stock.state, receipt."createdAt" AS "at", proof."createdAt" AS "proofAt"
    FROM (
      SELECT e.command->>'receiptBatchId' AS id, e.version, e."createdAt"
      FROM "WorldFlowEvent" e
      WHERE e."workspaceId" = ${workspaceId} AND e."flowId" = ${source.flowId} AND e."batchId" = ${source.id}
        AND e.version <= ${source.version} AND e.command->>'kind' = 'arrive' AND e.command->>'receiptBatchId' IS NOT NULL
      ORDER BY e.version LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}
    ) receipt
    JOIN "WorldBatch" stock ON stock.id = receipt.id
      AND stock."workspaceId" = ${workspaceId} AND stock."flowId" = ${source.flowId}
    ${deliveryProofJoin("stock")}
    ORDER BY receipt.version`;
  const items = rows.slice(0, limit).map(({ id, label, state, at, proofAt }) => {
    const { received, status, scrap, delivery, units, stage } = parseRecord(batchState.safeParse(state));
    return { id, label, at: at.toISOString(), received, status, scrap, delivery, units, stage,
      ...(proofAt && { proofRecordedAt: proofAt.toISOString() }) };
  });
  const balance = await deliveryBalance(tx, workspaceId, source, flow);
  const holds = await readHolds(tx, workspaceId, source, holdPage, balance.holds.reduce((n, row) => n + row.count, 0));
  return { page, items, more: rows.length > limit, balance, holds };
}

// Both the map and personal links count only wholly readable routes. Stop
// early when reading one map page, without loading any batch history here.
export async function* readableFlows(tx: Tx, actor: AppActor, workspaceId: string, viewer: Viewer, circles: Set<string>) {
  let cursor: string | undefined;
  let rank = 0;
  while (true) {
    const rows = await tx.worldFlow.findMany({
      where: { workspaceId }, take: flowLimit + 1,
      select: { id: true, title: true, definition: true },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    const defs = rows.map(({ id, title, definition }) =>
      ({ id, title, ...parseRecord(flowDefinition.safeParse(definition)) }));
    const access = await permissions(tx, actor, workspaceId, viewer, defs.flatMap(d => d.stages), circles);
    for (const def of defs) {
      if (def.stages.every(access.readable)) yield { def, access, flowPage: 1 + Math.floor(rank++ / flowLimit) };
    }
    if (rows.length <= flowLimit) return;
    cursor = rows.at(-1)!.id;
  }
}

export const inTransit = Prisma.sql`NOT closed AND state->'delivery'->>'departedAt' IS NOT NULL
  AND state->'delivery'->>'arrivedAt' IS NULL`;
export const arrivalOrder = Prisma.sql`ORDER BY (state->'delivery'->>'eta') COLLATE "C", id`;

// Find the move that opened this stage, even after repeated holds and
// resumes. A below-minimum advance proposes a change while held. Once
// accepted it is a real move with no note, which ends the previous context.
export const serviceOpening = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT e.command, e.version FROM "WorldFlowEvent" e
    WHERE e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
      AND e.version <= b.version - CASE WHEN b.state->>'status' = 'held' THEN 1 ELSE 0 END
      AND (e.command->>'kind' = 'advance' OR e.command->>'decision' = 'rework')
    ORDER BY e.version DESC LIMIT 1
  ) opening ON true`;

// Only the immediately preceding stage change can explain this submission.
// Ignore holds and releases, but never reach past a later advance for an old request.
export const serviceReview = Prisma.sql`
  ${serviceOpening}
  LEFT JOIN LATERAL (
    SELECT e.command, e.version FROM "WorldFlowEvent" e
    WHERE opening.command->>'kind' = 'advance' AND b.state->>'reworks' <> '0'
      AND e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
      AND e.version < opening.version
      AND (e.command->>'kind' = 'advance' OR e.command->>'decision' = 'rework')
    ORDER BY e.version DESC LIMIT 1
  ) prior ON true`;

export type ServiceHistory = {
  command: Prisma.JsonValue; version: number | null;
  previousCommand: Prisma.JsonValue; previousVersion: number | null;
};

export function serviceContext(id: string, history: ServiceHistory) {
  const { command, version, previousCommand, previousVersion } = history;
  const update = version === null ? undefined : serviceUpdate(command, id, version);
  const previous = previousVersion === null ? undefined : serviceUpdate(previousCommand, id, previousVersion);
  return { update, ...(previous?.kind === "returned" && { requestedChange: previous.note }) };
}

type ServiceContext = ReturnType<typeof serviceContext> & { clientReplyAt?: string };

// The active handoff is shared with readers of the route. Only a reviewer
// who can act at this stage sees the prior request beside a resubmission.
function serviceNotes(context: ServiceContext | undefined, canAct: boolean) {
  return {
    ...(context?.clientReplyAt && { clientReplyAt: context.clientReplyAt }),
    ...(context?.update && { serviceUpdate: context.update }),
    ...(canAct && context?.requestedChange && { requestedChange: context.requestedChange }),
  };
}

async function serviceUpdates(tx: Tx, workspaceId: string, ids: string[]) {
  const updates = new Map<string, ServiceContext>();
  if (!ids.length) return updates;
  // Closed requests have no active handoff. Select only the public event
  // time for the exact revision that task completion checks under lock.
  const rows = await tx.$queryRaw<(ServiceHistory & { id: string; replyAt: Date | null })[]>`
    SELECT b.id, opening.command, opening.version, prior.command AS "previousCommand", prior.version AS "previousVersion",
      NULL::timestamp AS "replyAt"
    FROM "WorldBatch" b ${serviceReview}
    WHERE b."workspaceId" = ${workspaceId} AND b.id = ANY(${ids}::text[]) AND NOT b.closed
      AND opening.version IS NOT NULL
    UNION ALL
    SELECT b.id, NULL, NULL, NULL, NULL, e."createdAt"
    FROM "WorldBatch" b JOIN "WorldFlowEvent" e
      ON e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id AND e.version = b.version
    WHERE b."workspaceId" = ${workspaceId} AND b.id = ANY(${ids}::text[]) AND b.closed
      AND b.state->>'status' = 'shipped' AND e.command->>'kind' = 'recordClientReply'`;
  for (const row of rows) updates.set(row.id, row.replyAt
    ? { clientReplyAt: row.replyAt.toISOString(), update: undefined }
    : serviceContext(row.id, row));
  return updates;
}

// For the most recent event e, recover the original completion even after
// multiple client replies. Both the desk queue and the receipt use this clock.
export const serviceCompletion = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT c.version, c."createdAt" FROM "WorldFlowEvent" c
    WHERE e.command->>'kind' = 'recordClientReply' AND c."workspaceId" = e."workspaceId"
      AND c."flowId" = e."flowId" AND c."batchId" = e."batchId" AND c.version < e.version
      AND c.command->>'kind' IN ('advance', 'resolve')
    ORDER BY c.version DESC LIMIT 1
  ) completion ON true
  LEFT JOIN LATERAL (
    SELECT r.version, r.command->>'decision' AS decision FROM "WorldFlowEvent" r
    WHERE e.command->>'decision' = 'update' AND r."workspaceId" = e."workspaceId"
      AND r."flowId" = e."flowId" AND r."batchId" = e."batchId"
      AND r.version > completion.version AND r.version < e.version
      AND r.command->>'kind' = 'recordClientReply' AND r.command->>'decision' IN ('accepted', 'changes')
    ORDER BY r.version DESC LIMIT 1
  ) last_decision ON true`;

function deskReply(command: Prisma.JsonValue, id: string, version: number) {
  const record = parseRecord(worldOperationCommand.safeParse(command));
  invariant(record.kind === "recordClientReply" && record.batchId === id && record.version + 1 === version,
    409, "INVALID_STATE", "Check the client reply.");
  return { decision: record.decision, note: record.note, version };
}

async function clientDesk(tx: Tx, actor: AppActor, workspaceId: string, batchId: string, circles?: Set<string>) {
  const viewer = await requireWorldAccess(tx, actor, workspaceId);
  invariant(viewer.access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
  const row = await tx.worldBatch.findFirst({
    where: { id: batchId, workspaceId, closed: true },
    select: { version: true, flowId: true, state: true, flow: { select: { definition: true } } },
  });
  invariant(row, 404, "NOT_FOUND", "Reply history unavailable.");
  const flow = parseRecord(flowDefinition.safeParse(row.flow.definition));
  const state = parseRecord(batchState.safeParse(row.state));
  const access = await permissions(tx, actor, workspaceId, { ...viewer, admin: false }, flow.stages, circles);
  const seat = flow.finish === "complete" && state.status === "shipped" && !state.delivery
    && state.stage === flow.stages.length - 1 && flow.stages.every(access.readable)
    && access.assigned(flow.stages[state.stage]);
  invariant(seat, 404, "NOT_FOUND", "Reply history unavailable.");
  return { viewer, seat, row };
}

// Only a current desk holder can start shared work from a private reply.
// Check the exact original receipt on retries even if another reply arrived.
export async function requireReplySource(
  tx: Tx, actor: AppActor, workspaceId: string, batchId: string, version: number, sourceId: string,
  reviewedVersion?: number,
) {
  const { row } = await clientDesk(tx, actor, workspaceId, batchId);
  const groupId = replyPrefix + batchId + ":" + version;
  if (row.version !== (reviewedVersion ?? version)) {
    const receipt = await tx.actionCreationSource.findUnique({
      where: { workspaceId_sourceType_sourceId: { workspaceId, sourceType: "WEB_REQUEST", sourceId } },
      select: { sourceGroupId: true },
    });
    invariant(receipt?.sourceGroupId === groupId, 409, "SOURCE_CHANGED", "Review the latest reply.");
  } else if (reviewedVersion !== undefined) {
    // Use the same effective decision as the desk. A later approval or
    // replacement request invalidates this source, even at a fresh revision.
    const [current] = await tx.$queryRaw<{ version: number }[]>`
      SELECT last_decision.version FROM "WorldFlowEvent" e
      ${serviceCompletion}
      WHERE e."workspaceId" = ${workspaceId} AND e."flowId" = ${row.flowId}
        AND e."batchId" = ${batchId} AND e.version = ${reviewedVersion}
        AND last_decision.decision = 'changes'`;
    invariant(current?.version === version, 409, "SOURCE_CHANGED", "Review the current change request.");
    return groupId;
  }
  const reply = await tx.worldFlowEvent.findFirst({
    where: { workspaceId, batchId, flowId: row.flowId, version, command: { path: ["kind"], equals: "recordClientReply" } },
    select: { id: true },
  });
  invariant(reply, 409, "SOURCE_CHANGED", "Check the client reply.");
  return groupId;
}

const historyQuery = z.strictObject({
  clientReplies: worldBatchId, version: z.coerce.number().int().positive().max(2_147_483_647),
  page: z.coerce.number().int().positive().max(100_000),
});

// Keep previous notes out of the map, task links and normal polling. Each
// page is a fresh desk check against the exact request revision on screen.
export async function readClientReplyHistory(actor: AppActor, workspaceId: string, options: unknown) {
  const parsed = historyQuery.safeParse(options);
  invariant(parsed.success, 400, "INVALID_INPUT", "Invalid reply history.");
  const { clientReplies: batchId, version, page } = parsed.data;
  const directory = await readWorldDirectory(actor, workspaceId, "circles");
  const circles = new Set(directory.circles.map(c => c.id));
  return prisma.$transaction(async tx => {
    const { viewer, seat, row } = await clientDesk(tx, actor, workspaceId, batchId, circles);
    invariant(version === row.version, 409, "SOURCE_CHANGED", "Review the latest reply.");
    const size = 5;
    const before = version - (page - 1) * size;
    // Seek by version, even for same-minute replies and very long histories.
    const rows = await tx.worldFlowEvent.findMany({
      where: { workspaceId, flowId: row.flowId, batchId, version: { lt: before, gte: before - size },
        command: { path: ["kind"], equals: "recordClientReply" } },
      orderBy: { version: "desc" }, take: size,
      select: { version: true, command: true, createdAt: true },
    });
    const items = rows.map(event => ({
      ...deskReply(event.command, batchId, event.version), recordedAt: event.createdAt.toISOString(),
    }));
    invariant(items.length && items.every((item, i) => item.version === before - 1 - i),
      409, "SOURCE_CHANGED", "Review the latest reply.");
    const followUps = await replyFollowUps(tx, actor, workspaceId, batchId, items.map(item => item.version));
    return { workspaceId, memberId: viewer.memberId, batchId, version, page, size, items, followUps,
      expiresAt: seat.expiresAt?.toISOString() ?? null };
  }, { isolationLevel: "RepeatableRead" });
}

// The response to a correction and the file handed to the last desk can differ.
// Both can predate recent activity. Look them up only for admitted results.
async function restoreServiceResults(tx: Tx, workspaceId: string, visible: Map<string, WorldBatch>) {
  const ids = [...visible.values()].filter(b => b.serviceResult).map(b => b.id);
  if (!ids.length) return;
  const rows = await tx.$queryRaw<{
    id: string; command: Prisma.JsonValue; version: number | null; reply: Prisma.JsonValue; next: number | null;
    incoming: Prisma.JsonValue; incomingVersion: number | null;
    client: Prisma.JsonValue; completedAt: Date | null; completedVersion: number | null;
    decision: ClientDecision | null; decisionVersion: number | null;
  }[]>`
    SELECT b.id, change.command, change.version, sent.command AS reply, sent.version AS next,
      desk.command AS incoming, desk.version AS "incomingVersion",
      CASE WHEN e.command->>'kind' = 'recordClientReply' THEN e.command END AS client,
      last_decision.decision, last_decision.version AS "decisionVersion",
      completion."createdAt" AS "completedAt", completion.version AS "completedVersion"
    FROM "WorldBatch" b
    JOIN "WorldFlowEvent" e ON e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId"
      AND e."batchId" = b.id AND e.version = b.version
    ${serviceCompletion}
    LEFT JOIN LATERAL (
      SELECT e.command, e.version FROM "WorldFlowEvent" e
      WHERE b.state->>'reworks' <> '0'
        AND e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
        AND e.version < b.version AND e.command->>'decision' = 'rework'
      ORDER BY e.version DESC LIMIT 1
    ) change ON true
    LEFT JOIN LATERAL (
      SELECT e.command, e.version FROM "WorldFlowEvent" e
      WHERE e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
        AND e.version > change.version AND e.version < COALESCE(completion.version, b.version) AND e.command->>'kind' = 'advance'
      ORDER BY e.version LIMIT 1
    ) sent ON true
    LEFT JOIN LATERAL (
      SELECT e.command, e.version FROM "WorldFlowEvent" e
      WHERE b.state->>'stage' <> '0'
        AND e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
        AND e.version <= b.version AND e.command->>'kind' = 'advance'
      -- The last advance completed the work or proposed the loss accepted at completion.
      -- The preceding advance opened this desk, even if it carried no note.
      ORDER BY e.version DESC LIMIT 1 OFFSET 1
    ) desk ON true
    WHERE b."workspaceId" = ${workspaceId} AND b.id = ANY(${ids}::text[]) AND b.closed`;
  for (const { id, command, version, reply, next, incoming, incomingVersion, client,
    completedAt, completedVersion, decision, decisionVersion } of rows) {
    const result = visible.get(id)?.serviceResult;
    if (!result) continue;
    if (client) {
      const current = visible.get(id)!.version;
      invariant(completedAt && completedVersion && completedVersion < current,
        409, "INVALID_STATE", "Check the original completion.");
      // Only recorded replies can advance a completed service request.
      result.clientReply = { ...deskReply(client, id, current), recordedAt: result.completedAt,
        earlier: current - completedVersion - 1,
        ...(decision && decisionVersion && { priorDecision: { decision, version: decisionVersion } }) };
      result.completedAt = completedAt.toISOString();
    }
    const change = version === null ? undefined : serviceUpdate(command, id, version);
    if (change?.kind === "returned") {
      const note = next === null ? undefined : serviceUpdate(reply, id, next);
      result.correction = { requested: change.note, handoff: note?.kind === "handoff" ? note.note : undefined };
    }
    if (incomingVersion !== null && (!result.correction || incomingVersion !== next)) {
      const handoff = serviceUpdate(incoming, id, incomingVersion);
      result.finalHandoff = handoff?.kind === "handoff" ? handoff.note : null;
    }
  }
}

// A reference is a 60-bit visual aid, not a unique identifier. Match only
// canonical IDs in this workspace, without fetching labels, notes or history.
// The destination reopens the full UUID under the current viewer's permissions.
export async function readWorldLot(actor: AppActor, workspaceId: string, value: bigint | undefined) {
  invariant(value !== undefined && value >= 0n && value < (1n << 60n), 400, "INVALID_INPUT", "Invalid lot reference.");
  const viewer = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(viewer.access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
  const directory = await readWorldDirectory(actor, workspaceId, "circles");
  const circles = new Set(directory.circles.map(c => c.id));
  const result = await prisma.$transaction(async tx => {
    // Same low 60 bits as lotReference(). Keep this scan inside PostgreSQL
    // so crossing a batch page never means loading the entire ledger.
    const rows = await tx.$queryRaw<{ id: string; flowId: string }[]>`
      SELECT id, "flowId" FROM (
        SELECT id, "flowId", CASE WHEN id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
          THEN ('x' || replace(id, '-', ''))::bit(128) END AS bits
        FROM "WorldBatch" WHERE "workspaceId" = ${workspaceId}
      ) lots
      WHERE substring(bits # (bits >> 60) # (bits >> 120) FROM 69 FOR 60)::bigint = ${value}`;
    let match: { batchId: string; flowPage: number } | null = null;
    if (rows.length) {
      const pending = new Set(rows.map(row => row.flowId));
      for await (const { def, flowPage } of readableFlows(tx, actor, workspaceId, viewer, circles)) {
        if (!pending.delete(def.id)) continue;
        if (def.finish !== "complete") for (const row of rows) {
          if (row.flowId !== def.id || !worldBatchId.safeParse(row.id).success) continue;
          if (match) return { match: null, ambiguous: true };
          match = { batchId: row.id, flowPage };
        }
        if (!pending.size) break;
      }
    }
    return { match, ambiguous: false };
  }, { isolationLevel: "RepeatableRead", timeout: 15_000 });
  invariant(directory.viewer.id === viewer.memberId && isDeepStrictEqual(viewer, await requireWorldAccess(prisma, actor, workspaceId)),
    409, "SOURCE_CHANGED", "Membership changed.");
  return { workspaceId, memberId: viewer.memberId, ...result };
}

type Page = { flowPage?: number; batchPage?: number; batchId?: string; receiptPage?: number; holdPage?: number; verifyRequest?: string; locateBatch?: boolean };
export async function readWorldOperations(
  actor: AppActor, workspaceId: string, visibleCircleIds: string[],
  { flowPage = 1, batchPage = 1, batchId, receiptPage, holdPage, verifyRequest, locateBatch }: Page = {},
): Promise<WorldOperations> {
  invariant([flowPage, batchPage, receiptPage ?? 1, holdPage ?? 1].every(i => Number.isSafeInteger(i) && i >= 1 && i <= 100_000)
    && (holdPage === undefined || receiptPage !== undefined)
    && (receiptPage === undefined || batchId !== undefined)
    && (verifyRequest === undefined || (batchId !== undefined && z.uuid().safeParse(verifyRequest).success))
    && (batchId === undefined || worldBatchId.safeParse(batchId).success),
    400, "INVALID_INPUT", "Invalid operations page.");
  return prisma.$transaction(async tx => {
    const viewer = await requireWorldAccess(tx, actor, workspaceId);
    const staged = new Set(visibleCircleIds);
    const flows: WorldFlow[] = [];
    const rights = new Map<string, Awaited<ReturnType<typeof permissions>>>();
    // A bookmark's page belongs to the original viewer at the time of sharing.
    // Retain one page of admitted flows at a time until the exact lot is found.
    const target = locateBatch && batchId ? await tx.worldBatch.findFirst({
      where: { workspaceId, id: batchId }, select: { flowId: true },
    }) : null;
    invariant(!locateBatch || target, 404, "NOT_FOUND", "Delivery unavailable.");
    let found = !target;
    for await (const { def, access, flowPage: currentPage } of readableFlows(tx, actor, workspaceId, viewer, staged)) {
      if (!found) {
        if (currentPage !== flowPage) {
          flows.length = 0;
          rights.clear();
          flowPage = currentPage;
        }
        found = def.id === target?.flowId;
      } else if (currentPage < flowPage) continue;
      const totals = {
        received: 0, inProgress: 0, shipped: 0, scrap: 0,
        stages: def.stages.map(() => ({ active: 0, held: 0, units: 0 })),
      };
      flows.push({ ...def, canReceive: access.canAct(def.stages[0]), totals });
      rights.set(def.id, access);
      if (flows.length > flowLimit) break;
    }
    invariant(found, 404, "NOT_FOUND", "Delivery unavailable.");
    const moreFlows = flows.length > flowLimit;
    if (moreFlows) flows.pop();
    const byId = new Map(flows.map(f => [f.id, f]));
    await loadTotals(tx, workspaceId, byId);
    const where = { workspaceId, flowId: { in: [...byId.keys()] } };
    const select = { id: true, flowId: true, label: true, version: true, state: true } as const;
    const rows = flows.length ? await tx.worldBatch.findMany({
      where, select,
      skip: (batchPage - 1) * batchLimit, take: batchLimit + 1,
      orderBy: [{ closed: "asc" }, { updatedAt: "desc" }, { id: "asc" }],
    }) : [];
    // Keep the map's next arrivals visible while paging through production
    // history. Restrict both lists to the same admitted flows and snapshot.
    const transit = flows.length ? await tx.$queryRaw<typeof rows>`
      SELECT id, "flowId", label, version, state
      FROM "WorldBatch"
      WHERE "workspaceId" = ${workspaceId} AND "flowId" = ANY(${[...byId.keys()]}::text[])
        AND ${inTransit}
      ${arrivalOrder}
      LIMIT ${batchLimit + 1}` : [];
    const page = rows.slice(0, batchLimit);
    const trips = transit.slice(0, batchLimit);
    const records = new Map([...page, ...trips].map(row => [row.id, row]));
    // A completed delivery can move off both pages. Selecting an ID never
    // expands the admitted set of flows or changes pagination.
    if (batchId && flows.length && !records.has(batchId)) {
      const selected = await tx.worldBatch.findFirst({ where: { ...where, id: batchId }, select });
      if (selected) records.set(selected.id, selected);
    }
    const shown = [...records.values()];
    // Join only the admitted batches in this snapshot. Alongside recent history,
    // keep the opening event and the single dispatch, even after repeated delays.
    const turns = shown.length ? await tx.$queryRaw<Turn[]>`
      SELECT e."batchId", e.version, e."createdAt", e.summary, e.command
      FROM "WorldBatch" b JOIN "WorldFlowEvent" e
        ON e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
      WHERE b."workspaceId" = ${workspaceId} AND b.id = ANY(${[...records.keys()]}::text[])
        AND e.version <= b.version AND (
          e.version = 1 OR e.version > b.version - ${historyLimit}
          OR (b.state->'delivery'->>'direction' = 'outbound' AND e.command->'delivery'->>'eta' IS NOT NULL)
        )
      ORDER BY e.version` : [];
    const history = new Map<string, WorldBatch["events"]>();
    const decisions = new Map<string, WorldBatch["stockDecision"]>();
    const proofs = new Map<string, string>();
    const updates = await serviceUpdates(tx, workspaceId, shown.filter(b => byId.get(b.flowId)?.finish === "complete")
      .map(b => b.id));
    const origins = new Map<string, Pick<WorldBatch, "expectedUnits" | "sourceBatchId" | "dispatchEta">>();
    for (const t of turns) {
      if (!t.batchId) continue;
      const command = t.command && typeof t.command === "object" && !Array.isArray(t.command) ? t.command : null;
      if (t.version === 1) {
        const expected = command?.kind === "expect" && order.safeParse(command);
        const portion = command?.kind === "receivedPortion" && portionOrigin.safeParse(command);
        if (expected && expected.success) origins.set(t.batchId, { expectedUnits: expected.data.units });
        if (portion && portion.success) origins.set(t.batchId, { sourceBatchId: portion.data.sourceBatchId });
      } else if (command?.delivery) {
        const sent = dispatch.safeParse(command);
        if (sent.success) origins.set(t.batchId, { ...origins.get(t.batchId), dispatchEta: sent.data.delivery.eta });
      }
      const version = records.get(t.batchId)!.version;
      if (t.version <= version - historyLimit) continue;
      if (command?.kind === "recordDeliveryProof" && t.version === version) {
        const proof = parseRecord(worldOperationCommand.safeParse(command));
        invariant(proof.kind === "recordDeliveryProof" && proof.batchId === t.batchId && proof.version + 1 === version,
          409, "INVALID_STATE", "Check the delivery evidence.");
        proofs.set(t.batchId, proof.note);
      }
      if (command?.kind === "resolve" && t.version === version) {
        const decision = stockDecision(t.batchId, version, command);
        if (decision) decisions.set(t.batchId, decision);
      }
      const events = history.get(t.batchId) ?? [];
      const receipt = command?.kind === "arrive" && partialReceipt.safeParse(command);
      events.push({ version: t.version, summary: t.summary, at: t.createdAt.toISOString(),
        ...(receipt && receipt.success && { receiptBatchId: receipt.data.receiptBatchId }) });
      history.set(t.batchId, events);
    }
    const visible = new Map<string, WorldBatch>();
    for (const { id, flowId, label, version, state } of shown) {
      const data = parseRecord(batchState.safeParse(state));
      const flow = byId.get(flowId)!;
      const current = flow.stages[data.stage];
      invariant(current, 409, "INVALID_STATE", "Batch stage unavailable.");
      const access = rights.get(flowId)!;
      const canAct = !isWorldBatchClosed(data) && access.canAct(current);
      const stock = flow.finish !== "complete" && data.status === "active";
      const dispatch = flow.finish !== "complete" && data.stage === flow.stages.length - 1
        && data.status === "shipped" && current.roleId && access.assigned(current);
      const events = history.get(id) ?? [];
      const last = events.at(-1);
      const proof = proofs.get(id);
      const sent = proof ? events.at(-2) : last;
      const completedAt = flow.finish === "complete" && data.status === "shipped" && !data.delivery
        && data.stage === flow.stages.length - 1 && access.assigned(current) && last?.version === version && last.at;
      visible.set(id, { id, flowId, label, version, ...data, ...origins.get(id), ...serviceNotes(updates.get(id), canAct),
        ...(stock && access.assigned(current) && { assignedStock: true }),
        ...(stock && decisions.has(id) && { stockDecision: decisions.get(id) }),
        ...(dispatch && data.delivery?.direction === "outbound" && data.delivery.arrivedAt && { canReviewDelivery: true }),
        ...(proof && { proofRecordedAt: last?.at }),
        ...(dispatch && data.delivery?.direction !== "outbound" && sent?.version === version - (proof ? 1 : 0)
          && { untrackedDispatchAt: sent.at, ...(proof && { deliveryProofNote: proof }) }),
        ...(completedAt && { serviceResult: { completedAt } }), canAct, events });
    }
    await restoreServiceResults(tx, workspaceId, visible);
    await restoreReceiptLinks(tx, workspaceId, visible);
    const selected = batchId && visible.get(batchId);
    const selectedBatch = selected ? { ...selected } : null;
    if (selectedBatch && viewer.access.actions !== "none") {
      const followUps = await recentFollowUps(tx, actor, workspaceId, batchPrefix + selectedBatch.id);
      if (followUps.length) selectedBatch.followUps = followUps;
      const result = selectedBatch.serviceResult;
      if (result?.clientReply) {
        const reply = result.clientReply;
        const work = await replyFollowUps(tx, actor, workspaceId, selectedBatch.id, [reply.version]);
        if (work.length) selectedBatch.serviceResult = { ...result, clientReply: { ...reply, followUps: work } };
      }
      if (selectedBatch.proofRecordedAt || selectedBatch.delivery?.direction === "outbound" && selectedBatch.delivery.arrivedAt) {
        const open = await openShortages(tx, actor, workspaceId, [selectedBatch.id]);
        selectedBatch.shortages = open.get(selectedBatch.id);
      }
    }
    // A newer version could be someone else's shipment. Check the writer's
    // receipt in this snapshot without exposing request IDs or replaying a move.
    if (selectedBatch && verifyRequest) {
      const receipt = await tx.worldFlowEvent.findUnique({
        where: {
          workspaceId_requestId: { workspaceId, requestId: verifyRequest },
          actorMemberId: viewer.memberId, flowId: selectedBatch.flowId, batchId: selectedBatch.id,
          version: { lte: selectedBatch.version },
        },
        select: { version: true },
      });
      if (receipt) selectedBatch.confirmedVersion = receipt.version;
    }
    if (receiptPage && selectedBatch?.latestReceiptBatchId) {
      selectedBatch.receipts = await readReceiptPage(tx, workspaceId, selectedBatch, byId.get(selectedBatch.flowId)!, receiptPage, holdPage);
    } else if (selectedBatch && selectedBatch.status !== "held" &&
      (selectedBatch.sourceBatchId || selectedBatch.latestReceiptBatchId)) {
      Object.assign(selectedBatch, await sourceStock(tx, workspaceId, selectedBatch, holdPage));
    }
    const moreBatches = rows.length > batchLimit;
    return {
      flows, batches: page.map(row => visible.get(row.id)!),
      deliveries: trips.map(row => visible.get(row.id)!), hasMoreDeliveries: transit.length > batchLimit,
      selectedBatch,
      ...(locateBatch && { selectedFlowPage: flowPage }),
      canCreate: viewer.admin, hasMore: moreFlows || moreBatches,
      hasMoreFlows: moreFlows, hasMoreBatches: moreBatches,
    };
  }, { isolationLevel: "RepeatableRead", timeout: 15_000 });
}

async function lockStageAuthority(tx: Tx, workspaceId: string, memberId: string, stages: WorldStage[]) {
  const ids = [...new Set(stages.flatMap(s => s.circleId ? [s.circleId] : []))];
  if (!ids.length) return;
  await tx.$queryRaw`SELECT id FROM "Circle" WHERE "workspaceId" = ${workspaceId}
    AND id = ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
  const roles = stages.flatMap(s => s.roleId ? [s.roleId] : []);
  await tx.$queryRaw`SELECT r.id FROM "Role" r JOIN "Circle" c ON r."circleId" = c.id
    WHERE c."workspaceId" = ${workspaceId} AND c.id = ANY(${ids}::text[])
      AND (r.id = ANY(${roles}::text[]) OR EXISTS
        (SELECT 1 FROM "RoleAssignment" a WHERE a."memberId" = ${memberId} AND a."roleId" = r.id))
    ORDER BY r.id FOR SHARE OF r`;
  await tx.$queryRaw`SELECT a.id FROM "RoleAssignment" a JOIN "Role" r ON a."roleId" = r.id
    JOIN "Circle" c ON c.id = r."circleId" WHERE c."workspaceId" = ${workspaceId}
      AND c.id = ANY(${ids}::text[]) AND a."memberId" = ${memberId}
    ORDER BY a.id FOR SHARE OF a`;
}

export async function commandWorldOperations(actor: AppActor, workspaceId: string, command: unknown) {
  const parsed = worldOperationCommand.safeParse(command);
  invariant(parsed.success, 400, "INVALID_INPUT", "Check the flow, units and stage details.");
  const move = parsed.data;
  return prisma.$transaction(async tx => {
    const { requestId } = move;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}), hashtext(${requestId}))`;
    if ("batchId" in move) {
      await tx.$queryRaw`SELECT id FROM "WorldBatch" WHERE "workspaceId" = ${workspaceId}
        AND id = ${move.batchId} FOR UPDATE`;
    }
    if (actor.kind === "user") {
      await tx.$queryRaw`SELECT m.id FROM "Member" m JOIN "User" u ON u.id = m."userId"
        WHERE m."workspaceId" = ${workspaceId} AND m."userId" = ${actor.user.id} FOR SHARE OF m, u`;
    }
    const viewer = await requireWorldAccess(tx, actor, workspaceId);
    const actorMemberId = viewer.memberId;
    const prior = await tx.worldFlowEvent.findUnique({
      where: { workspaceId_requestId: { workspaceId, requestId } },
    });
    const followUp = move.kind === "recordClientReply" || move.kind === "recordDeliveryProof";
    if (prior) {
      const partial = partialReceipt.safeParse(prior.command);
      const original = partial.success ? { ...move, receiptBatchId: partial.data.receiptBatchId } : move;
      invariant(prior.actorMemberId === actorMemberId && isDeepStrictEqual(prior.command, original),
        409, "IDEMPOTENCY_CONFLICT", "Request was already used.");
      if (!followUp) {
        return { flowId: prior.flowId, batchId: prior.batchId, version: prior.version };
      }
    }
    const event = { workspaceId, actorMemberId, requestId, command: move };
    if (move.kind === "createFlow") {
      invariant(viewer.admin, 403, "FORBIDDEN", "A workspace administrator configures flows.");
      const { title, unit, output, stages, finish } = move;
      await lockStageAuthority(tx, workspaceId, actorMemberId, stages);
      const access = await permissions(tx, actor, workspaceId, viewer, stages);
      invariant(stages.every(access.readable), 404, "NOT_FOUND", "One or more stage owners are unavailable.");
      const flow = await tx.worldFlow.create({
        data: { workspaceId, createdByMemberId: actorMemberId, title, definition: { unit, output, stages, ...(finish && { finish }) } },
      });
      const receipt = { flowId: flow.id, batchId: null, version: 1 };
      await tx.worldFlowEvent.create({ data: { ...receipt, ...event, summary: "Created flow." } });
      return receipt;
    }

    const row = "batchId" in move ? await tx.worldBatch.findFirst({
      where: { workspaceId, id: move.batchId },
    }) : null;
    const flowId = "flowId" in move ? move.flowId : row?.flowId;
    invariant(flowId, 404, "NOT_FOUND", "Flow or batch unavailable.");
    const flow = await tx.worldFlow.findFirst({ where: { id: flowId, workspaceId } });
    invariant(flow, 404, "NOT_FOUND", "Flow or batch unavailable.");
    const definition = parseRecord(flowDefinition.safeParse(flow.definition));
    await lockStageAuthority(tx, workspaceId, actorMemberId, definition.stages);
    // Only a current assignee can attest to a closed result, even on retry.
    const access = await permissions(tx, actor, workspaceId, followUp ? { ...viewer, admin: false } : viewer, definition.stages);
    invariant(definition.stages.every(access.readable), 404, "NOT_FOUND", "Flow or batch unavailable.");
    const old = row ? parseRecord(batchState.safeParse(row.state)) : null;
    const stage = definition.stages[old?.stage ?? 0];
    invariant(stage && access.canAct(stage), 403, "FORBIDDEN", "Only the current stage owner can act here.");
    if (prior) return { flowId: prior.flowId, batchId: prior.batchId, version: prior.version };
    invariant(!("version" in move) || move.version === row?.version, 409, "VERSION_CONFLICT",
      "Review the latest change before acting.");
    const { state, summary, portion } = nextWorldBatch(definition, old, move);
    if (move.kind === "recordDeliveryProof") {
      // Under the batch lock, accept proof exactly once, directly after dispatch.
      const sent = await tx.worldFlowEvent.findFirst({
        where: { workspaceId, flowId, batchId: move.batchId, version: move.version }, select: { command: true },
      });
      const dispatch = worldOperationCommand.safeParse(sent?.command).data;
      invariant((dispatch?.kind === "advance" || (dispatch?.kind === "resolve" && dispatch.decision === "release"))
        && !dispatch.delivery && dispatch.batchId === move.batchId && dispatch.version + 1 === move.version,
      409, "INVALID_STATE", "Check the latest delivery record before recording proof.");
    }
    const version = (row?.version ?? 0) + 1;
    const closed = isWorldBatchClosed(state);
    let batchId: string;
    if ("flowId" in move) {
      const batch = await tx.worldBatch.create({
        data: { workspaceId, flowId, label: move.label, version, state, closed },
      });
      batchId = batch.id;
    } else {
      const updated = await tx.worldBatch.updateMany({
        where: { workspaceId, flowId, id: move.batchId, version: move.version, closed: followUp },
        data: { version, state, closed },
      });
      invariant(updated.count === 1, 409, "VERSION_CONFLICT", "The batch has changed.");
      batchId = move.batchId;
    }
    const receipt = { batchId, flowId, version };
    let recorded: Prisma.InputJsonValue = move;
    if (portion && row) {
      const first = await tx.worldFlowEvent.findFirst({
        where: { workspaceId, flowId, batchId, version: 1 }, select: { command: true },
      });
      const ordered = parseRecord(order.safeParse(first?.command)).units;
      const end = ordered - state.units;
      invariant(end >= portion.units, 409, "INVALID_STATE", "Review the original delivery quantity.");
      const label = `${row.label} · ${end - portion.units + 1}–${end}`;
      const stock = await tx.worldBatch.create({
        data: { workspaceId, flowId, label, version: 1, state: portion, closed: false },
      });
      // This server-only link is never accepted as client input. Both legs and
      // both receipts commit together under the same request and delivery locks.
      await tx.worldFlowEvent.create({ data: {
        workspaceId, flowId, batchId: stock.id, actorMemberId, requestId: randomUUID(), version: 1,
        command: { kind: "receivedPortion", sourceBatchId: row.id, sourceVersion: version },
        summary: `Received ${portion.units} ${definition.unit} from ${portion.supplier} against ${row.label}.`,
      } });
      recorded = { ...move, receiptBatchId: stock.id };
    }
    await tx.worldFlowEvent.create({ data: { ...receipt, ...event, command: recorded, summary } });
    return receipt;
  }, { timeout: 15_000 });
}
