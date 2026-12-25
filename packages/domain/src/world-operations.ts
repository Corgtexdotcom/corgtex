import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type WorldFlowEvent } from "@prisma/client";
import { z } from "zod";
import { prisma, type AppActor } from "@corgtex/shared";
import { AppError, invariant } from "./errors";
import { activeRoleAssignmentWhere } from "./role-assignment-activity";
import { readableArtifactIds } from "./source-lineage";
import { readWorldDirectory, requireWorldAccess, worldEnabledForWorkspace } from "./world-directory";
import {
  batchState, flowDefinition, isWorldBatchClosed, nextWorldBatch, worldBatchId, worldOperationCommand,
  type WorldBatch, type WorldFlow, type WorldOperations, type WorldStage,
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
  const assignments = !viewer.admin && circles.size && viewer.access.roles !== "none"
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
  function canAct(stage: WorldStage) {
    return readable(stage) && (viewer.admin || active.some(a => (!a.expiresAt || a.expiresAt > new Date())
      && (stage.roleId ? a.roleId === stage.roleId : parent.get(a.roleId) === stage.circleId)));
  }
  return { readable, canAct, assigned: (stage: WorldStage) => active.find(a => a.roleId === stage.roleId) };
}

function parseRecord<T>(result: { success: true; data: T } | { success: false }) {
  invariant(result.success, 409, "INVALID_STATE", "The stored production record needs review.");
  return result.data;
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

async function deliveryBalance(tx: Tx, workspaceId: string, source: WorldBatch, flow: WorldFlow) {
  // An untracked dispatch can still carry the inbound arrival. Only a
  // tracked outbound trip tells us whether the customer received the goods.
  const rows = await tx.$queryRaw<{
    delivered: boolean | null;
    stage: number; status: WorldBatch["status"]; id: string; batches: bigint; units: bigint; scrap: bigint;
  }[]>`
    SELECT (state->>'stage')::int AS stage, state->>'status' AS status,
      CASE WHEN state->'delivery'->>'direction' = 'outbound' THEN state->'delivery'->>'arrivedAt' IS NOT NULL END AS delivered,
      MIN(stock.id) AS id, COUNT(*) AS batches, SUM((state->>'units')::int) AS units, SUM((state->>'scrap')::int) AS scrap
    ${deliveryLots(workspaceId, source)}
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
    const { stage, units, question } = parseRecord(batchState.safeParse(state));
    invariant(question, 409, "INVALID_STATE", "Hold details unavailable.");
    return { id, label, stage, units, question };
  });
  return { page, pages, items };
}

// A child can be in Dispatch while its original order is off both visible pages.
// Follow the recorded source within the admitted flow, never the supplier or label.
async function sourceHolds(tx: Tx, workspaceId: string, batch: WorldBatch, page = 1) {
  const source = batch.sourceBatchId ? await tx.worldBatch.findFirst({
    where: { id: batch.sourceBatchId, workspaceId, flowId: batch.flowId },
    select: { id: true, flowId: true, version: true },
  }) : batch;
  if (!source) return;
  const [held] = await tx.$queryRaw<{ total: bigint; units: bigint | null }[]>`
    SELECT COUNT(*) AS total, SUM((stock.state->>'units')::int) AS units
    ${deliveryLots(workspaceId, source)}
    WHERE stock.state->>'status' = 'held'`;
  if (!held.total) return;
  return { units: Number(held.units), ...await readHolds(tx, workspaceId, source, page, Number(held.total)) };
}

// Page the source ledger in arrival order. Later deliveries append to the
// list, and a stock change never moves an earlier receipt to another page.
async function readReceiptPage(tx: Tx, workspaceId: string, source: WorldBatch, flow: WorldFlow, page: number, holdPage = 1) {
  const limit = 6;
  const rows = await tx.$queryRaw<{ id: string; label: string; state: Prisma.JsonValue; at: Date }[]>`
    SELECT stock.id, stock.label, stock.state, receipt."createdAt" AS "at"
    FROM (
      SELECT e.command->>'receiptBatchId' AS id, e.version, e."createdAt"
      FROM "WorldFlowEvent" e
      WHERE e."workspaceId" = ${workspaceId} AND e."flowId" = ${source.flowId} AND e."batchId" = ${source.id}
        AND e.version <= ${source.version} AND e.command->>'kind' = 'arrive' AND e.command->>'receiptBatchId' IS NOT NULL
      ORDER BY e.version LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}
    ) receipt
    JOIN "WorldBatch" stock ON stock.id = receipt.id
      AND stock."workspaceId" = ${workspaceId} AND stock."flowId" = ${source.flowId}
    ORDER BY receipt.version`;
  const items = rows.slice(0, limit).map(({ id, label, state, at }) => {
    const { received, status, scrap, delivery, units, stage } = parseRecord(batchState.safeParse(state));
    return { id, label, at: at.toISOString(), received, status, scrap, delivery, units, stage };
  });
  const balance = await deliveryBalance(tx, workspaceId, source, flow);
  const holds = await readHolds(tx, workspaceId, source, holdPage, balance.holds.reduce((n, row) => n + row.count, 0));
  return { page, items, more: rows.length > limit, balance, holds };
}

// Both the map and personal links count only wholly readable routes. Stop
// early when reading one map page, without loading any batch history here.
async function* readableFlows(tx: Tx, actor: AppActor, workspaceId: string, viewer: Viewer, circles: Set<string>) {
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

const inTransit = Prisma.sql`NOT closed AND state->'delivery'->>'departedAt' IS NOT NULL
  AND state->'delivery'->>'arrivedAt' IS NULL`;
const arrivalOrder = Prisma.sql`ORDER BY (state->'delivery'->>'eta') COLLATE "C", id`;
const arrivalsPerPage = 3;

// Personal responsibility comes from holding the named role, never from an
// administrator override or an unrelated seat in the same circle.
async function roleArrivals(tx: Tx, actor: AppActor, workspaceId: string, viewer: Viewer, circles: Set<string>, page: number) {
  type Route = { flowPage: number; flow: string; unit: string; stage: string; position: number; expiresAt: string | null };
  const inbound = new Map<string, Route>();
  const outbound = new Map<string, Route>();
  for await (const { def, access, flowPage } of readableFlows(tx, actor, workspaceId, { ...viewer, admin: false }, circles)) {
    if (def.finish === "complete") continue;
    for (const [routes, position] of [[inbound, 0], [outbound, def.stages.length - 1]] as const) {
      const stage = def.stages[position];
      const seat = access.assigned(stage);
      if (seat) routes.set(def.id, { flowPage, flow: def.title, unit: def.unit, stage: stage.name, position,
        expiresAt: seat.expiresAt?.toISOString() ?? null });
    }
  }
  if (!inbound.size && !outbound.size) return null;
  // Filter before paging. The map's first 96 trips may all belong to others.
  const rows = await tx.$queryRaw<{ id: string; flowId: string; label: string; state: Prisma.JsonValue }[]>`
    SELECT id, "flowId", label, state FROM "WorldBatch"
    WHERE "workspaceId" = ${workspaceId} AND ${inTransit} AND (
      (state->'delivery'->>'direction' = 'inbound' AND "flowId" = ANY(${[...inbound.keys()]}::text[])) OR
      (state->'delivery'->>'direction' = 'outbound' AND "flowId" = ANY(${[...outbound.keys()]}::text[])))
    ${arrivalOrder} LIMIT ${arrivalsPerPage + 1} OFFSET ${(page - 1) * arrivalsPerPage}`;
  if (!rows.length && page === 1) return null;
  const items = rows.slice(0, arrivalsPerPage).map(({ id, flowId, label, state }) => {
    const { delivery, units, stage, supplier } = parseRecord(batchState.safeParse(state));
    invariant(delivery && !delivery.arrivedAt, 409, "SOURCE_CHANGED", "Delivery changed.");
    const { direction, destination, carrier, eta } = delivery;
    const route = (direction === "inbound" ? inbound : outbound).get(flowId);
    invariant(route && route.position === stage, 409, "SOURCE_CHANGED", "Delivery stage changed.");
    return { id, label, direction, party: direction === "inbound" ? supplier : destination, carrier, eta, units,
      unit: route.unit, stage: route.stage, flow: route.flow, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > arrivalsPerPage };
}

export async function readRoleDeliveries(actor: AppActor, workspaceId: string, memberId: string, page = 1) {
  if (!worldEnabledForWorkspace(workspaceId)) return null;
  invariant(Number.isSafeInteger(page) && page > 0 && page <= 100_000, 400, "INVALID_INPUT", "Invalid delivery page.");
  try {
    const viewer = await requireWorldAccess(prisma, actor, workspaceId);
    const { actions, circles, roles } = viewer.access;
    if (viewer.memberId !== memberId || [actions, circles, roles].includes("none")) return null;
    // Avoid building a directory in workspaces without any shipments.
    const open = await prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM "WorldBatch" WHERE "workspaceId" = ${workspaceId} AND ${inTransit} LIMIT 1`;
    if (!open.length) return null;
    const directory = await readWorldDirectory(actor, workspaceId, "circles");
    const ids = new Set(directory.circles.map(c => c.id));
    const trips = await prisma.$transaction(tx => roleArrivals(tx, actor, workspaceId, viewer, ids, page),
      { isolationLevel: "RepeatableRead", timeout: 15_000 });
    invariant(directory.viewer.id === memberId && isDeepStrictEqual(viewer, await requireWorldAccess(prisma, actor, workspaceId))
      && !trips?.items.some(t => t.expiresAt && Date.parse(t.expiresAt) <= Date.now()),
      409, "SOURCE_CHANGED", "Delivery access changed.");
    return trips;
  } catch (error) {
    if (error instanceof AppError && [403, 404].includes(error.status)) return null;
    throw error;
  }
}

type Page = { flowPage?: number; batchPage?: number; batchId?: string; receiptPage?: number; holdPage?: number; verifyRequest?: string };
export async function readWorldOperations(
  actor: AppActor, workspaceId: string, visibleCircleIds: string[],
  { flowPage = 1, batchPage = 1, batchId, receiptPage, holdPage, verifyRequest }: Page = {},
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
    const rights = new Map<string, (stage: WorldStage) => boolean>();
    for await (const { def, access, flowPage: currentPage } of readableFlows(tx, actor, workspaceId, viewer, staged)) {
      if (currentPage < flowPage) continue;
      const totals = {
        received: 0, inProgress: 0, shipped: 0, scrap: 0,
        stages: def.stages.map(() => ({ active: 0, held: 0, units: 0 })),
      };
      flows.push({ ...def, canReceive: access.canAct(def.stages[0]), totals });
      rights.set(def.id, access.canAct);
      if (flows.length > flowLimit) break;
    }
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
      if (t.version <= records.get(t.batchId)!.version - historyLimit) continue;
      const events = history.get(t.batchId) ?? [];
      const receipt = command?.kind === "arrive" && partialReceipt.safeParse(command);
      events.push({ version: t.version, summary: t.summary, at: t.createdAt.toISOString(),
        ...(receipt && receipt.success && { receiptBatchId: receipt.data.receiptBatchId }) });
      history.set(t.batchId, events);
    }
    const visible = new Map<string, WorldBatch>();
    for (const { id, flowId, label, version, state } of shown) {
      const data = parseRecord(batchState.safeParse(state));
      const current = byId.get(flowId)!.stages[data.stage];
      invariant(current, 409, "INVALID_STATE", "Batch stage unavailable.");
      const canAct = !isWorldBatchClosed(data) && rights.get(flowId)!(current);
      visible.set(id, { id, flowId, label, version, ...data, ...origins.get(id), canAct, events: history.get(id) ?? [] });
    }
    await restoreReceiptLinks(tx, workspaceId, visible);
    const selected = batchId && visible.get(batchId);
    const selectedBatch = selected ? { ...selected } : null;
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
      selectedBatch.sourceHolds = await sourceHolds(tx, workspaceId, selectedBatch, holdPage);
    }
    const moreBatches = rows.length > batchLimit;
    return {
      flows, batches: page.map(row => visible.get(row.id)!),
      deliveries: trips.map(row => visible.get(row.id)!), hasMoreDeliveries: transit.length > batchLimit,
      selectedBatch,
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
    if (prior) {
      const partial = partialReceipt.safeParse(prior.command);
      const original = partial.success ? { ...move, receiptBatchId: partial.data.receiptBatchId } : move;
      invariant(prior.actorMemberId === actorMemberId && isDeepStrictEqual(prior.command, original),
        409, "IDEMPOTENCY_CONFLICT", "Request was already used.");
      return { flowId: prior.flowId, batchId: prior.batchId, version: prior.version };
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
    const access = await permissions(tx, actor, workspaceId, viewer, definition.stages);
    invariant(definition.stages.every(access.readable), 404, "NOT_FOUND", "Flow or batch unavailable.");
    const old = row ? parseRecord(batchState.safeParse(row.state)) : null;
    const stage = definition.stages[old?.stage ?? 0];
    invariant(stage && access.canAct(stage), 403, "FORBIDDEN", "Only the current stage owner can act here.");
    invariant(!("version" in move) || move.version === row?.version, 409, "VERSION_CONFLICT",
      "Review the latest change before acting.");
    const { state, summary, portion } = nextWorldBatch(definition, old, move);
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
        where: { workspaceId, flowId, id: move.batchId, version: move.version, closed: false },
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
