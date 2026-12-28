import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PracticeTurn, Prisma } from "@prisma/client";
import { env, getMcpOrigin, getSupportAuthorizationContext, prisma, type AppActor } from "@corgtex/shared";
import { z } from "zod";
import { isGlobalOperator, requireWorkspaceMembership } from "./auth";
import { AppError, invariant } from "./errors";
import { humanMemberIdentityWhere } from "./member-identity";
import { indexRoster } from "./member-roster";
import { resolveSingleModuleAccess } from "./module-access";
import { getModuleByKey } from "./modules";
import { effectivePractice, nextPractice } from "./practice-rules";
import type { PracticeBoard, PracticeCommand, PracticeEvent, PracticeState } from "./practice-types";
import { practicePrefix, recentFollowUps } from "./task-origins";

const id = z.string().trim().min(1).max(191);
const text = z.string().trim().min(1).max(2000);
const cents = z.number().int().min(0).max(1_000_000_000);
const uuid = z.string().uuid();
const command = z.strictObject({
  requestId: uuid,
  caseId: uuid,
  expectedVersion: z.number().int().nonnegative().max(2147483646),
  step: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("OPEN"), method: z.enum(["SHIFT", "ADVICE", "CONSENT", "BALLOT"]),
      title: z.string().trim().min(1).max(160), terms: text, source: text, fallback: text,
      leadId: id, eligibleIds: z.array(id).min(1).max(500),
      endsAt: z.iso.datetime().transform(s => new Date(s).toISOString()),
      ceilingCents: cents.optional(), rule: z.enum(["ALL_RESPOND", "MAJORITY", "NO_BLOCK"]).optional(),
    }),
    z.strictObject({ kind: z.enum(["CLAIM", "PASS", "RELEASE"]) }),
    z.strictObject({ kind: z.literal("QUOTE"), amountCents: cents, recurring: z.boolean(), evidence: text }),
    z.strictObject({ kind: z.enum(["ADVISE", "DECIDE", "STOP"]), evidence: text }),
    z.strictObject({ kind: z.literal("RESPOND"), choice: z.enum(["YES", "NO", "ABSTAIN", "BLOCK"]), evidence: text }),
    z.strictObject({ kind: z.literal("REVISE"), terms: text, evidence: text }),
  ]),
});

type Tx = Prisma.TransactionClient;
type Head = Pick<PracticeTurn, "workspaceId" | "caseId" | "version" | "state" | "epochs" | "endsAt">;
const headFields = { workspaceId: true, caseId: true, version: true, state: true, epochs: true, endsAt: true } as const;
const testClock = new AsyncLocalStorage<string>();

// Test-only time travel. No API accepts client time as the time of a decision.
export function runWithPracticeClock<T>(iso: string, fn: () => Promise<T>) {
  const url = new URL(process.env.DATABASE_URL ?? "");
  invariant(process.env.NODE_ENV === "test" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    && url.pathname === "/corgtex_test", 403, "FORBIDDEN", "Synthetic time requires the local test database.");
  return testClock.run(new Date(iso).toISOString(), fn);
}

async function now(tx: Tx) {
  const frozen = testClock.getStore();
  if (frozen) return frozen;
  const [clock] = await tx.$queryRaw<{ instant: Date }[]>`SELECT clock_timestamp() AS instant`;
  return clock.instant.toISOString();
}

async function requireParticipant(tx: Tx, actor: AppActor, workspaceId: string) {
  invariant(actor.kind === "user" && !actor.user.isSupportAccount && !getMcpOrigin(),
    403, "FORBIDDEN", "Use a direct member session.");
  const membership = await requireWorkspaceMembership({ tx, actor, workspaceId });
  invariant(membership, 403, "FORBIDDEN", "Active membership required.");
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
  invariant(workspace?.slug && workspace.slug !== "jnj-demo", 403, "FORBIDDEN", "Practices are unavailable.");
  return { memberId: membership.id, userId: actor.user.id };
}

export function practiceMemberWhere(workspaceId: string): Prisma.MemberWhereInput {
  return {
    workspaceId, isActive: true, mergedIntoMemberId: null, ...humanMemberIdentityWhere(),
    user: {
      isSupportAccount: false, workspaceSupportGrants: { none: { workspaceId } },
      email: { not: "demo@jnj-demo.corgtex.app", mode: "insensitive" },
    },
  };
}

async function participants(tx: Tx, workspaceId: string, ids?: string[]) {
  return tx.member.findMany({
    where: {
      ...practiceMemberWhere(workspaceId),
      ...(ids && { id: { in: ids } }),
    },
    select: { id: true, role: true, userId: true, practiceEpoch: true, user: { select: { displayName: true } } },
    orderBy: [{ user: { displayName: "asc" } }, { id: "asc" }],
  });
}

type People = Awaited<ReturnType<typeof participants>>;
function viewer(people: People, identity: { memberId: string; userId: string }) {
  const member = people.find(p => p.id === identity.memberId && p.userId === identity.userId);
  invariant(member, 403, "FORBIDDEN", "Active human membership required.");
  return { memberId: member.id, isAdmin: member.role === "ADMIN" };
}

// Losing a seat cannot silently lower the threshold. Epochs also distinguish a
// restored account from a person with continuous authority under this mandate.
function activeIds(people: Pick<People[number], "id" | "practiceEpoch">[], epochs: Record<string, number>) {
  return people.filter(p => !Object.hasOwn(epochs, p.id) || epochs[p.id] === p.practiceEpoch).map(p => p.id);
}

// Internal shared read policy. The member brief must use the same clock, identity
// checks and mandate epochs as a single practice, including in frozen replays.
export { now as practiceNow, requireParticipant as requirePracticeParticipant, activeIds as practiceActiveIds };

function displayNames(people: People) {
  return Array.from(indexRoster(people).values(), ({ id, name }) => ({ id, name }));
}

export function decisionWorkEnabled(actor: AppActor) {
  return process.env.CORGTEX_MEMBER_HOME === "1" && process.env.CORGTEX_PRACTICES === "1"
    && actor.kind === "user" && !isGlobalOperator(actor) && !getSupportAuthorizationContext()?.origin;
}

function decision(state: PracticeState) {
  return state.method === "CONSENT" || state.method === "BALLOT";
}

async function canSeeWork(tx: Tx, workspaceId: string, member: People[number]) {
  const actions = getModuleByKey("actions");
  return actions && await resolveSingleModuleAccess({
    workspaceId, memberId: member.id, role: member.role, module: actions, db: tx,
  }) !== "none";
}

async function lockSeats(tx: Tx, workspaceId: string, ids: string[]) {
  await tx.$queryRaw`SELECT m.id FROM "Member" m JOIN "User" u ON u.id = m."userId"
    WHERE m."workspaceId" = ${workspaceId} AND m.id = ANY(${ids}::text[])
    ORDER BY m.id FOR SHARE OF m, u`;
  return participants(tx, workspaceId, ids);
}

// In the publication transaction, check the same decision and seats the lead
// saw. Neither a stopped decision nor an expired mandate can start new work.
export async function requirePracticeSource(
  tx: Tx, actor: AppActor, workspaceId: string, { caseId, version }: { caseId: string; version: number },
) {
  invariant(decisionWorkEnabled(actor), 404, "NOT_FOUND", "Decision unavailable.");
  const identity = await requireParticipant(tx, actor, workspaceId);
  const [head] = await tx.$queryRaw<Pick<Head, "state" | "epochs">[]>`
    SELECT state, epochs FROM "PracticeTurn"
    WHERE "workspaceId" = ${workspaceId} AND "caseId" = ${caseId} AND version = ${version} AND "isCurrent"
    FOR SHARE`;
  invariant(head, 404, "NOT_FOUND", "Decision unavailable.");
  const state = head.state as PracticeState;
  invariant(decision(state) && state.leadId === identity.memberId, 403, "FORBIDDEN", "Decision lead required.");
  const people = await lockSeats(tx, workspaceId, [state.leadId, ...state.eligibleIds]);
  const person = viewer(people, identity);
  const effective = effectivePractice(state, {
    ...person, now: await now(tx), activeIds: activeIds(people, head.epochs as Record<string, number>),
  });
  invariant(effective.phase === "ACTIVE", 409, "INVALID_STATE", "Review the current decision.");
  return practicePrefix + caseId;
}

// The Action may outlast the mandate. Leave the live terms and fallback on
// the decision page so a task snapshot never grants continuing authority.
export async function taskPracticeLinks(actor: AppActor, workspaceId: string, ids: string[], locked?: Tx) {
  if (!ids.length || !decisionWorkEnabled(actor)) return [];
  const read = async (tx: Tx) => {
    const identity = await requireParticipant(tx, actor, workspaceId);
    // A stopped decision, expired mandate or lost seat can keep the same text
    // revision. Re-evaluate authority under the same locks used at publication.
    const heads = locked
      ? await tx.$queryRaw<Pick<Head, "caseId" | "state" | "epochs">[]>`
          SELECT "caseId", state, epochs FROM "PracticeTurn"
          WHERE "workspaceId" = ${workspaceId} AND "caseId" = ANY(${ids}::text[]) AND "isCurrent"
          ORDER BY "caseId" FOR SHARE`
      : await tx.practiceTurn.findMany({
          where: { workspaceId, caseId: { in: ids }, isCurrent: true },
          select: { caseId: true, state: true, epochs: true }, orderBy: { caseId: "asc" },
        });
    const records = heads.map(row => ({ ...row, state: row.state as PracticeState })).filter(row => decision(row.state));
    const seats = [...new Set([identity.memberId, ...records.flatMap(({ state }) => [state.leadId, ...state.eligibleIds])])];
    const people = await (locked ? lockSeats : participants)(tx, workspaceId, seats);
    const person = viewer(people, identity);
    const member = people.find(p => p.id === identity.memberId)!;
    if (!await canSeeWork(tx, workspaceId, member)) return [];
    const instant = await now(tx);
    return records.map(({ caseId, state, epochs }) => {
      const { phase } = effectivePractice(state, {
        ...person, now: instant, activeIds: activeIds(people, epochs as Record<string, number>),
      });
      return { caseId, title: state.title, revision: state.revision, phase };
    });
  };
  try {
    return locked ? await read(locked) : await prisma.$transaction(read, { isolationLevel: "RepeatableRead" });
  } catch (error) {
    if (error instanceof AppError && [403, 404].includes(error.status)) return [];
    throw error;
  }
}

export function practiceRevision(links: Awaited<ReturnType<typeof taskPracticeLinks>>) {
  if (!links.length) return undefined;
  return createHash("sha256").update(JSON.stringify(links.map(p => [p.caseId, p.revision, p.phase]))).digest("hex");
}

export async function listPractices(
  actor: AppActor, workspaceId: string, opts: { page?: number; caseId?: string; through?: string } = {},
): Promise<PracticeBoard> {
  const page = opts.page ?? 1;
  invariant(Number.isSafeInteger(page) && page >= 1 && Number.isSafeInteger(page * 20)
    && (opts.through === undefined || (!opts.caseId && uuid.safeParse(opts.through).success))
    && (opts.caseId === undefined || uuid.safeParse(opts.caseId).success), 400, "INVALID_INPUT", "Check the page or record.");
  return prisma.$transaction(async tx => {
    const identity = await requireParticipant(tx, actor, workspaceId);
    const people = await participants(tx, workspaceId);
    const person = viewer(people, identity);
    // Keep the order tied to opening a case. A later reply, stop or expiry
    // must never push an unseen case onto an earlier page.
    const anchor = opts.through ? await tx.practiceTurn.findFirst({
      where: { workspaceId, version: 1, caseId: opts.through }, select: { createdAt: true, caseId: true },
    }) : null;
    invariant(!opts.through || anchor, 404, "NOT_FOUND", "Unknown page boundary.");
    const rows = opts.caseId ? [{ caseId: opts.caseId }] : await tx.practiceTurn.findMany({
      where: { workspaceId, version: 1, ...(anchor && { OR: [
        { createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, caseId: { gte: anchor.caseId } },
      ] }) },
      orderBy: [{ createdAt: "desc" }, { caseId: "asc" }],
      skip: (page - 1) * 20, take: 21, select: { caseId: true },
    });
    const through = opts.through ?? (!opts.caseId && page === 1 ? rows[0]?.caseId : undefined);
    const pageIds = rows.slice(0, 20).map(row => row.caseId);
    const current = await tx.practiceTurn.findMany({
      where: { workspaceId, isCurrent: true, caseId: { in: pageIds } }, select: headFields,
    });
    invariant(!opts.caseId || current.length, 404, "NOT_FOUND", "Practice not found.");
    invariant(current.length === pageIds.length, 409, "INVALID_STATE", "Cannot load the complete page.");
    const byId = new Map(current.map(row => [row.caseId, row]));
    const heads = pageIds.map(id => byId.get(id)!);
    const history = await tx.practiceTurn.findMany({
      where: { workspaceId, caseId: { in: heads.map(h => h.caseId) } },
      select: { caseId: true, version: true, actorMemberId: true, createdAt: true, step: true },
      orderBy: { version: "asc" },
    });
    const events = new Map<string, PracticeEvent[]>();
    for (const h of history) {
      const turns = events.get(h.caseId) ?? [];
      turns.push({ version: h.version, actorId: h.actorMemberId, at: h.createdAt.toISOString(), step: h.step as PracticeEvent["step"] });
      events.set(h.caseId, turns);
    }
    const instant = await now(tx);
    const items: PracticeBoard["items"] = heads.map(head => {
      const ids = activeIds(people, head.epochs as Record<string, number>);
      const state = effectivePractice(head.state as PracticeState, { ...person, now: instant, activeIds: ids });
      return { caseId: head.caseId, version: head.version, activeIds: ids, state, events: events.get(head.caseId) ?? [] };
    });
    const record = opts.caseId && items[0];
    if (record && decision(record.state) && decisionWorkEnabled(actor)
      && await canSeeWork(tx, workspaceId, people.find(p => p.id === person.memberId)!)) {
      const canCreate = record.state.phase === "ACTIVE" && record.state.leadId === person.memberId;
      const tasks = await recentFollowUps(tx, actor, workspaceId, practicePrefix + record.caseId);
      if (canCreate || tasks.length) record.work = { canCreate, tasks };
    }
    return { ...person, items, members: displayNames(people), now: instant, page, through, hasMore: rows.length > 20 };
  }, { isolationLevel: "RepeatableRead" });
}

async function append(
  tx: Tx, head: Head | null, row: { workspaceId: string; caseId: string; requestId: string; actorMemberId: string;
    step: PracticeEvent["step"]; state: PracticeState; epochs: Record<string, number>; instant: string },
) {
  if (head) {
    const { workspaceId, caseId, version } = head;
    const marked = await tx.practiceTurn.updateMany({
      where: { workspaceId, caseId, version, isCurrent: true }, data: { isCurrent: false },
    });
    invariant(marked.count === 1, 409, "VERSION_CONFLICT", "Review the latest record.");
  }
  const { instant, ...data } = row;
  return tx.practiceTurn.create({
    data: { ...data, createdAt: new Date(instant), version: (head?.version ?? 0) + 1, endsAt: new Date(row.state.endsAt) },
    select: { caseId: true, version: true },
  });
}

export async function submitPractice(actor: AppActor, workspaceId: string, input: PracticeCommand) {
  const parsed = command.safeParse(input);
  invariant(parsed.success, 400, "INVALID_INPUT", "Check the practice details.");
  const { caseId, step, requestId, expectedVersion } = parsed.data;
  return prisma.$transaction(async tx => {
    const identity = await requireParticipant(tx, actor, workspaceId);
    const actorMemberId = identity.memberId;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${actorMemberId}), hashtext(${requestId}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}), hashtext(${caseId}))`;
    const head = await tx.practiceTurn.findFirst({ where: { workspaceId, caseId, isCurrent: true }, select: headFields });
    const old = head ? head.state as PracticeState : null;
    const setup = old ?? (step.kind === "OPEN" ? step : null);
    invariant(setup, 404, "NOT_FOUND", "Practice not found.");
    const ids = [...new Set([actorMemberId, setup.leadId, ...setup.eligibleIds])];
    const people = await lockSeats(tx, workspaceId, ids);
    const person = viewer(people, identity);
    const prior = await tx.practiceTurn.findUnique({
      where: { workspaceId_actorMemberId_requestId: { workspaceId, actorMemberId, requestId } },
      select: { caseId: true, version: true, step: true },
    });
    if (prior) {
      invariant(prior.caseId === caseId && prior.version === expectedVersion + 1 && isDeepStrictEqual(prior.step, step),
        409, "IDEMPOTENCY_CONFLICT", "That request was already used.");
      return { caseId, version: prior.version };
    }
    invariant((head?.version ?? 0) === expectedVersion, 409, "VERSION_CONFLICT", "Review the latest record.");
    const epochs = head ? head.epochs as Record<string, number> :
      Object.fromEntries(people.filter(p => p.id === setup.leadId || setup.eligibleIds.includes(p.id)).map(p => [p.id, p.practiceEpoch]));
    const instant = await now(tx);
    const state = nextPractice(old, step, { ...person, now: instant, activeIds: activeIds(people, epochs) });
    return append(tx, head, { workspaceId, caseId, actorMemberId, requestId, step, state, epochs, instant });
  });
}

// A late or interrupted worker cannot extend authority. The reader and writer
// independently enforce the deadline. The worker adds one durable expiry receipt.
export async function finalizeExpiredPractices(batchSize = 25, workspaceId?: string) {
  invariant(Number.isSafeInteger(batchSize) && batchSize >= 1 && batchSize <= 100, 400, "INVALID_INPUT", "Invalid expiry batch.");
  return prisma.$transaction(async tx => {
    const instant = await now(tx);
    const scope = env.DEPLOYMENT_WORKSPACE_SCOPE_SLUG || null;
    // Prisma binds a Date as timestamptz. The stored deadline is UTC in a
    // timestamp column, so compare in UTC regardless of the worker's session.
    const rows = await tx.$queryRaw<Head[]>`
      SELECT t."workspaceId", t."caseId", t.version, t.state, t.epochs, t."endsAt"
      FROM "PracticeTurn" t JOIN "Workspace" w ON w.id = t."workspaceId"
      WHERE t."isCurrent" AND t."endsAt" <= (${new Date(instant)}::timestamptz AT TIME ZONE 'UTC')
        AND t.state->>'phase' IN ('OPEN', 'ACTIVE', 'REVIEW')
        AND (${workspaceId ?? null}::text IS NULL OR t."workspaceId" = ${workspaceId ?? null})
        AND (${scope}::text IS NULL OR w.slug = ${scope})
        AND NOT EXISTS (SELECT 1 FROM "WorkspaceFeatureFlag" f WHERE f."workspaceId" = t."workspaceId"
          AND f.flag = 'operator_import_inactive' AND f.enabled)
      ORDER BY t."endsAt", t."caseId" LIMIT ${batchSize} FOR UPDATE OF t SKIP LOCKED`;
    for (const head of rows) {
      const state = effectivePractice(head.state as PracticeState, { memberId: "system", isAdmin: false, now: instant, activeIds: [] });
      invariant(state.phase === "EXPIRED", 409, "INVALID_STATE", "Inconsistent deadline.");
      await append(tx, head, {
        workspaceId: head.workspaceId, caseId: head.caseId, actorMemberId: "system", requestId: randomUUID(),
        state, step: { kind: "EXPIRE" }, epochs: head.epochs as Record<string, number>, instant,
      });
    }
    return rows.length;
  });
}
