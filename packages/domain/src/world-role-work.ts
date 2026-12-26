import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { prisma, type AppActor } from "@corgtex/shared";
import { AppError, invariant } from "./errors";
import { readWorldDirectory, requireWorldAccess, worldEnabledForWorkspace } from "./world-directory";
import { batchState, serviceUpdate } from "./world-flow";
import { arrivalOrder, inTransit, readableFlows } from "./world-operations";

type Tx = Prisma.TransactionClient;
type Viewer = Awaited<ReturnType<typeof requireWorldAccess>>;
type Route = { flowId: string; flowPage: number; flow: string; unit: string; stage: string; position: number; expiresAt: string | null };
type Load = { id: string; flowId: string; label: string; state: Prisma.JsonValue };
type Pages = { trips?: number; requests?: number };
const pageSize = 3;

// A single pass preserves the map’s readable flow ranks and admits both
// queues under the same role proofs. Admin overrides are not personal work.
async function routesForMember(tx: Tx, actor: AppActor, workspaceId: string, viewer: Viewer, circles: Set<string>) {
  const inbound = new Map<string, Route>();
  const outbound = new Map<string, Route>();
  const services = new Map<string, Route>();
  for await (const { def, access, flowPage } of readableFlows(tx, actor, workspaceId, { ...viewer, admin: false }, circles)) {
    def.stages.forEach((stage, position) => {
      const seat = access.assigned(stage);
      if (!seat) return;
      const route = { flowId: def.id, flowPage, flow: def.title, unit: def.unit, stage: stage.name, position,
        expiresAt: seat.expiresAt?.toISOString() ?? null };
      if (def.finish === "complete") {
        services.set(def.id + "/" + position, route);
      } else {
        if (position === 0) inbound.set(def.id, route);
        if (position === def.stages.length - 1) outbound.set(def.id, route);
      }
    });
  }
  return { inbound, outbound, services };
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
    return { id, label, direction, party: direction === "inbound" ? supplier : destination, carrier, eta, units,
      unit: route.unit, stage: route.stage, flow: route.flow, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > pageSize };
}

// Match the exact (flow, stage) pair before limiting. A reviewer may hold
// just one stage on a route with hundreds of other open requests.
async function serviceRequests(tx: Tx, workspaceId: string, { services }: Routes, page: number) {
  if (!services.size) return null;
  const routes = [...services.values()];
  const rows = await tx.$queryRaw<(Load & { version: number; command: Prisma.JsonValue | null })[]>`
    SELECT b.id, b."flowId", b.label, b.version, b.state, latest.command
    FROM "WorldBatch" b
    JOIN unnest(${routes.map(r => r.flowId)}::text[], ${routes.map(r => String(r.position))}::text[]) AS duty(flow, stage)
      ON duty.flow = b."flowId" AND duty.stage = b.state->>'stage'
    LEFT JOIN LATERAL (
      SELECT e.command FROM "WorldFlowEvent" e
      WHERE e."workspaceId" = b."workspaceId" AND e."flowId" = b."flowId" AND e."batchId" = b.id
        AND e.version = b.version AND e.command->>'kind' IN ('advance','resolve')
      LIMIT 1
    ) latest ON true
    WHERE b."workspaceId" = ${workspaceId} AND NOT b.closed AND b.state->>'status' IN ('held','active')
    ORDER BY CASE WHEN b.state->>'status' = 'held' THEN 0
      WHEN latest.command->>'decision' = 'rework' THEN 1 ELSE 2 END, b."updatedAt", b.id
    LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
  if (!rows.length && page === 1) return null;
  const items = rows.slice(0, pageSize).map(({ id, flowId, label, state, command, version }) => {
    const { stage, supplier, question, units, status } = readState(state);
    const route = services.get(flowId + "/" + stage);
    invariant(route, 409, "SOURCE_CHANGED", "Request stage changed.");
    const update = status === "active" ? serviceUpdate(command, id, version) : undefined;
    return { id, label, requester: supplier, question, update, units, unit: route.unit, stage: route.stage,
      flow: route.flow, flowPage: route.flowPage, expiresAt: route.expiresAt };
  });
  return { items, more: rows.length > pageSize };
}

export async function readRoleWork(actor: AppActor, workspaceId: string, memberId: string, { trips = 1, requests = 1 }: Pages = {}) {
  if (!worldEnabledForWorkspace(workspaceId)) return null;
  invariant([trips, requests].every(n => Number.isSafeInteger(n) && n > 0 && n <= 100_000),
    400, "INVALID_INPUT", "Invalid role work page.");
  try {
    const viewer = await requireWorldAccess(prisma, actor, workspaceId);
    const { actions, circles, roles } = viewer.access;
    if (viewer.memberId !== memberId || [actions, circles, roles].includes("none")) return null;
    const open = await prisma.worldBatch.findFirst({ where: { workspaceId, closed: false }, select: { id: true } });
    if (!open) return null;
    const directory = await readWorldDirectory(actor, workspaceId, "circles");
    const ids = new Set(directory.circles.map(c => c.id));
    const result = await prisma.$transaction(async tx => {
      const routes = await routesForMember(tx, actor, workspaceId, viewer, ids);
      return {
        deliveries: await roleArrivals(tx, workspaceId, routes, trips),
        requests: await serviceRequests(tx, workspaceId, routes, requests),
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
