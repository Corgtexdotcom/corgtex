import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { prisma, type AppActor } from "@corgtex/shared";
import { AppError, invariant } from "./errors";
import { openShortages } from "./task-origins";
import { readWorldDirectory, requireWorldAccess, worldEnabledForWorkspace } from "./world-directory";
import { batchState, serviceUpdate, type ClientDecision, type ClientReplyKind } from "./world-flow";
import {
  arrivalOrder, deliveryProofJoin, inTransit, readableFlows, serviceCompletion, serviceContext, serviceOpening, serviceReview, type ServiceHistory,
} from "./world-operations";

type Tx = Prisma.TransactionClient;
type Viewer = Awaited<ReturnType<typeof requireWorldAccess>>;
type Route = { flowId: string; flowPage: number; flow: string; unit: string; stage: string; minYield?: number; position: number; expiresAt: string | null };
type Load = { id: string; flowId: string; label: string; state: Prisma.JsonValue };
type Pages = { trips?: number; requests?: number; stock?: number; confirmed?: number; untracked?: number; followup?: number };
const pageSize = 3;

// One pass preserves the map’s readable flow ranks and role proofs.
// Admin overrides are not personal work.
async function routesForMember(tx: Tx, actor: AppActor, workspaceId: string, viewer: Viewer, circles: Set<string>) {
  const inbound = new Map<string, Route>();
  const outbound = new Map<string, Route>();
  const services = new Map<string, Route>();
  const clientDesks = new Map<string, Route & { stages: string[] }>();
  const stock = new Map<string, Route & { shared: boolean }>();
  for await (const { def, access, flowPage } of readableFlows(tx, actor, workspaceId, { ...viewer, admin: false }, circles)) {
    def.stages.forEach((stage, position) => {
      const seat = access.assigned(stage);
      if (!seat) return;
      const route = { flowId: def.id, flowPage, flow: def.title, unit: def.unit, stage: stage.name, minYield: stage.minYield, position,
        expiresAt: seat.expiresAt?.toISOString() ?? null };
      if (def.finish === "complete") {
        services.set(def.id + "/" + position, route);
        if (position === def.stages.length - 1) {
          clientDesks.set(def.id, { ...route, stages: def.stages.map(s => s.name) });
        }
      } else {
        stock.set(def.id + "/" + position, { ...route, shared: !stage.roleId });
        // Only named roles get personal arrival reminders.
        if (!stage.roleId) return;
        if (position === 0) inbound.set(def.id, route);
        if (position === def.stages.length - 1) outbound.set(def.id, route);
      }
    });
  }
  return { inbound, outbound, services, clientDesks, stock };
}

type Routes = Awaited<ReturnType<typeof routesForMember>>;

function readState(state: Prisma.JsonValue) {
  const parsed = batchState.safeParse(state);
  invariant(parsed.success, 409, "INVALID_STATE", "The stored work needs review.");
  return parsed.data;
}

async function roleArrivals(tx: Tx, workspaceId: string, { inbound, outbound }: Routes, page: number) {
  if (!inbound.size && !outbound.size) return null;
  // Filter before paging. The map's first 96 trips may all belong to others.
  const rows = await tx.$queryRaw<Load[]>`
    SELECT id, "flowId", label, state FROM "WorldBatch"
    WHERE "workspaceId" = ${workspaceId} AND ${inTransit} AND (
      (state->'delivery'->>'direction' = 'inbound' AND "flowId" = ANY(${[...inbound.keys()]}::text[])) OR
      (state->'delivery'->>'direction' = 'outbound' AND "flowId" = ANY(${[...outbound.keys()]}::text[])))
    ${arrivalOrder} LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  if (!rows.length && page === 1) return null;
  const items = rows.slice(0, pageSize).map(({ id, flowId, label, state }) => {
    const { delivery, units, stage, supplier } = readState(state);
    invariant(delivery && !delivery.arrivedAt, 409, "SOURCE_CHANGED", "Delivery changed.");
    const { direction, destination, carrier, eta } = delivery;
    const route = (direction === "inbound" ? inbound : outbound).get(flowId);
    invariant(route && route.position === stage, 409, "SOURCE_CHANGED", "Delivery stage changed.");
    return { id, label, supplier, direction, party: direction === "inbound" ? supplier : destination, carrier, eta, units,
      unit: route.unit, stage: route.stage, flow: route.flow, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > pageSize };
}

// Match exact (flow, stage) pairs before limiting. Other stages on the
// same route may have hundreds of open lots or requests.
function assignedStages(routes: ReadonlyMap<string, Route>) {
  const entries = [...routes.values()];
  return Prisma.sql`JOIN unnest(${entries.map(r => r.flowId)}::text[], ${entries.map(r => String(r.position))}::text[])
    AS duty(flow, stage) ON duty.flow = b."flowId" AND duty.stage = b.state->>'stage'`;
}

async function confirmedDeliveries(tx: Tx, actor: AppActor, workspaceId: string, { outbound }: Routes, page: number) {
  if (!outbound.size) return null;
  // Sort by confirmation time. A supplier arrival is never a customer receipt.
  const rows = await tx.$queryRaw<(Load & { proofAt: Date | null })[]>`
    SELECT b.id, b."flowId", b.label, b.state, proof."createdAt" AS "proofAt"
    FROM "WorldBatch" b ${assignedStages(outbound)} ${deliveryProofJoin("b")}
    WHERE b."workspaceId" = ${workspaceId} AND b.closed AND b.state->>'status' = 'shipped'
      AND (proof.id IS NOT NULL OR (b.state->'delivery'->>'direction' = 'outbound'
        AND b.state->'delivery'->>'arrivedAt' IS NOT NULL))
    ORDER BY COALESCE(proof."createdAt", (b.state->'delivery'->>'arrivedAt')::timestamp) DESC, b.id
    LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  if (!rows.length && page === 1) return null;
  const shipments = rows.slice(0, pageSize);
  const open = await openShortages(tx, actor, workspaceId, shipments.map(row => row.id));
  const items = shipments.map(({ id, flowId, label, state, proofAt }) => {
    const { delivery, units, scrap, stage, supplier } = readState(state);
    const route = outbound.get(flowId);
    invariant(route && route.position === stage, 409, "SOURCE_CHANGED", "Confirmation changed.");
    const item = { id, label, supplier, units, scrap, unit: route.unit, flow: route.flow,
      ...(open.has(id) && { shortageOpen: true }),
      stage: route.stage, flowPage: route.flowPage, expiresAt: route.expiresAt };
    if (proofAt) return { ...item, proofRecordedAt: proofAt.toISOString() };
    invariant(delivery?.direction === "outbound" && delivery.arrivedAt, 409, "SOURCE_CHANGED", "Confirmation changed.");
    const { destination, carrier, arrivedAt } = delivery;
    return { ...item, destination, carrier, arrivedAt };
  });
  return { items, more: rows.length > pageSize };
}

async function untrackedDispatches(tx: Tx, workspaceId: string, { outbound }: Routes, page: number) {
  if (!outbound.size) return null;
  // Only unresolved dispatches belong here. Filter the current event before paging.
  const rows = await tx.$queryRaw<(Load & { dispatchedAt: Date | null })[]>`
    SELECT b.id, b."flowId", b.label, b.state, e."createdAt" AS "dispatchedAt"
    FROM "WorldBatch" b ${assignedStages(outbound)}
    LEFT JOIN "WorldFlowEvent" e ON e."workspaceId" = b."workspaceId"
      AND e."flowId" = b."flowId" AND e."batchId" = b.id AND e.version = b.version
    WHERE b."workspaceId" = ${workspaceId} AND b.closed AND b.state->>'status' = 'shipped'
      AND b.state->'delivery'->>'direction' IS DISTINCT FROM 'outbound'
      AND e.command->>'kind' IS DISTINCT FROM 'recordDeliveryProof'
    ORDER BY b."updatedAt" DESC, b.id LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  if (!rows.length && page === 1) return null;
  const items = rows.slice(0, pageSize).map(({ id, flowId, label, state, dispatchedAt }) => {
    const { delivery, units, scrap, stage, supplier } = readState(state);
    const route = outbound.get(flowId);
    invariant(route && route.position === stage && delivery?.direction !== "outbound" && dispatchedAt,
      409, "SOURCE_CHANGED", "Dispatch history changed.");
    return { id, label, units, scrap, supplier, dispatchedAt: dispatchedAt.toISOString(), unit: route.unit, flow: route.flow,
      stage: route.stage, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > pageSize };
}

async function stockAtStage(tx: Tx, workspaceId: string, { stock }: Routes, page: number) {
  if (!stock.size) return null;
  const rows = await tx.$queryRaw<Load[]>`
    SELECT b.id, b."flowId", b.label, b.state
    FROM "WorldBatch" b ${assignedStages(stock)}
    WHERE b."workspaceId" = ${workspaceId} AND NOT b.closed AND b.state->>'status' IN ('held','active')
    ORDER BY (b.state->>'status' = 'held') DESC, b."updatedAt", b.id
    LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  if (!rows.length && page === 1) return null;
  const items = rows.slice(0, pageSize).map(({ id, flowId, label, state }) => {
    const { stage, supplier, question, units, proposedUnits } = readState(state);
    const route = stock.get(flowId + "/" + stage);
    invariant(route, 409, "SOURCE_CHANGED", "Batch stage changed.");
    return { id, label, supplier, question, units, unit: route.unit, stage: route.stage, shared: route.shared,
      ...(proposedUnits !== null && { proposedUnits, minYield: route.minYield }),
      flow: route.flow, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > pageSize };
}

async function serviceRequests(tx: Tx, workspaceId: string, { services }: Routes, page: number) {
  if (!services.size) return null;
  const rows = await tx.$queryRaw<(Load & ServiceHistory)[]>`
    SELECT b.id, b."flowId", b.label, opening.version, b.state, opening.command,
      prior.command AS "previousCommand", prior.version AS "previousVersion"
    FROM "WorldBatch" b ${assignedStages(services)}
    ${serviceReview}
    WHERE b."workspaceId" = ${workspaceId} AND NOT b.closed AND b.state->>'status' IN ('held','active')
    ORDER BY CASE WHEN b.state->>'status' = 'held' THEN 0
      WHEN opening.command->>'decision' = 'rework' THEN 1 ELSE 2 END, b."updatedAt", b.id
    LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  if (!rows.length && page === 1) return null;
  const items = rows.slice(0, pageSize).map(({ id, flowId, label, state, ...history }) => {
    const { stage, supplier, question, units, proposedUnits } = readState(state);
    const route = services.get(flowId + "/" + stage);
    invariant(route, 409, "SOURCE_CHANGED", "Request stage changed.");
    return { id, label, requester: supplier, question, ...serviceContext(id, history), units, unit: route.unit, stage: route.stage,
      ...(proposedUnits !== null && { proposedUnits, minYield: route.minYield }),
      flow: route.flow, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > pageSize };
}

// The last desk can check results and see which requests are back with a
// colleague. Exclude its own actionable work before paging, even on shared desks.
async function clientFollowup(tx: Tx, workspaceId: string, { clientDesks, services }: Routes, page: number) {
  if (!clientDesks.size) return null;
  const rows = await tx.$queryRaw<(Load & {
    completedAt: Date | null; command: Prisma.JsonValue; version: number | null;
    reply: ClientReplyKind | null; previous: ClientDecision | null;
  })[]>`
    WITH eligible AS (
      SELECT b.id, b."flowId", b.label, b.state, b.closed, b."updatedAt", b.version AS current_version,
        opening.command, opening.version
      FROM "WorldBatch" b ${serviceOpening}
      WHERE b."workspaceId" = ${workspaceId} AND b."flowId" = ANY(${[...clientDesks.keys()]}::text[])
        AND NOT b.closed AND b.state->>'status' IN ('held','active') AND b.state->>'reworks' <> '0'
        AND NOT ((b."flowId" || '/' || (b.state->>'stage')) = ANY(${[...services.keys()]}::text[]))
        AND opening.command->>'decision' = 'rework'
      UNION ALL
      SELECT b.id, b."flowId", b.label, b.state, b.closed, b."updatedAt", b.version, NULL, NULL
      FROM "WorldBatch" b ${assignedStages(clientDesks)}
      WHERE b."workspaceId" = ${workspaceId} AND b.closed AND b.state->>'status' = 'shipped'
      ORDER BY closed, "updatedAt" DESC, id
      LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}
    )
    SELECT b.id, b."flowId", b.label, b.state, b.command, b.version,
      COALESCE(completion."createdAt", e."createdAt") AS "completedAt",
      CASE WHEN e.command->>'kind' = 'recordClientReply' THEN e.command->>'decision' END AS reply,
      last_decision.decision AS previous
    FROM eligible b LEFT JOIN "WorldFlowEvent" e ON b.closed AND e."workspaceId" = ${workspaceId}
      AND e."flowId" = b."flowId" AND e."batchId" = b.id AND e.version = b.current_version
    ${serviceCompletion}
    ORDER BY b.closed, b."updatedAt" DESC, b.id`;
  if (!rows.length && page === 1) return null;
  const items = rows.slice(0, pageSize).map(({ id, flowId, label, state, completedAt, command, version, reply, previous }) => {
    const clientDecision = reply === "update" ? previous : reply;
    const { stage, supplier, units, received, delivery } = readState(state);
    const route = clientDesks.get(flowId);
    const update = version === null ? undefined : serviceUpdate(command, id, version);
    invariant(route && route.stages[stage] && !delivery && (completedAt || update?.kind === "returned"),
      409, "SOURCE_CHANGED", "Request history changed.");
    return { id, label, requester: supplier, units, received, unit: route.unit, stage: route.stages[stage],
      completedAt: completedAt?.toISOString() ?? null, change: update?.note,
      ...(clientDecision && { clientDecision }),
      ...(reply === "update" && { clientUpdate: true }),
      flow: route.flow, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > pageSize };
}

export async function readRoleWork(actor: AppActor, workspaceId: string, memberId: string,
  { trips = 1, requests = 1, stock = 1, confirmed = 1, untracked = 1, followup = 1 }: Pages = {}) {
  if (!worldEnabledForWorkspace(workspaceId)) return null;
  invariant([trips, requests, stock, confirmed, untracked, followup].every(n => Number.isSafeInteger(n) && n > 0 && n <= 100_000),
    400, "INVALID_INPUT", "Invalid role work page.");
  try {
    const viewer = await requireWorldAccess(prisma, actor, workspaceId);
    const { actions, circles, roles } = viewer.access;
    if (viewer.memberId !== memberId || [actions, circles, roles].includes("none")) return null;
    const batch = await prisma.worldBatch.findFirst({ where: { workspaceId }, select: { id: true } });
    if (!batch) return null;
    const directory = await readWorldDirectory(actor, workspaceId, "circles");
    const ids = new Set(directory.circles.map(c => c.id));
    const result = await prisma.$transaction(async tx => {
      const routes = await routesForMember(tx, actor, workspaceId, viewer, ids);
      return {
        deliveries: await roleArrivals(tx, workspaceId, routes, trips),
        confirmed: await confirmedDeliveries(tx, actor, workspaceId, routes, confirmed),
        untracked: await untrackedDispatches(tx, workspaceId, routes, untracked),
        requests: await serviceRequests(tx, workspaceId, routes, requests),
        followup: await clientFollowup(tx, workspaceId, routes, followup),
        stock: await stockAtStage(tx, workspaceId, routes, stock),
      };
    }, { isolationLevel: "RepeatableRead", timeout: 15_000 });
    invariant(directory.viewer.id === memberId && isDeepStrictEqual(viewer, await requireWorldAccess(prisma, actor, workspaceId))
      && !Object.values(result).some(list => list?.items.some(item => item.expiresAt && Date.parse(item.expiresAt) <= Date.now())),
      409, "SOURCE_CHANGED", "Role work access changed.");
    return result;
  } catch (error) {
    // World is optional. A person without World access can still use Today.
    if (error instanceof AppError && [403, 404].includes(error.status)) return null;
    throw error;
  }
}
