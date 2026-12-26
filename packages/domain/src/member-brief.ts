import { memberRoster, type RosterMember } from "./member-roster";
import type { Prisma } from "@prisma/client";
import { prisma, type AppActor } from "@corgtex/shared";
import { invariant } from "./errors";
import { practiceActions } from "./practice-preview";
import { effectivePractice } from "./practice-rules";
import type { PracticeContext, PracticeMethod, PracticeState } from "./practice-types";
import { practiceActiveIds, practiceMemberWhere, practiceNow, requirePracticeParticipant } from "./practices";

type View = "today" | "team";
type PracticeSignal = "QUOTE" | "ADVISE" | "RESPOND" | "DECIDE" | "REVISE" | "CLAIM" | "MINE" |
  "BLOCKED" | "REVIEW" | "OPEN" | "ACTIVE" | "COVERED" | "VACANT";
type Summary = { id: string; title: string; terms: string; version: number };
export type MemberBriefRow = Summary & ({
  kind: "commitment";
  signal: "REPLY" | "WAITING" | "PAUSED";
  peer: string | null;
  offer: "OFFER" | "COUNTER";
  isOwner: boolean;
} | {
  kind: "practice";
  method: PracticeMethod;
  phase: "OPEN" | "ACTIVE" | "REVIEW";
  signal: PracticeSignal;
  lead: string | null;
  owner: string | null;
  endsAt: string;
  fallback: string;
  source: string;
  quoteRevision?: number;
  consentRevision?: number;
  amountCents?: number;
  ceilingCents?: number;
});

type ShiftStop = Summary & { fallback: string; reason: string; endedAt: string; endsAt: string };
type RecordedResponse = Summary & Pick<PracticeState, "endsAt" | "fallback" | "phase"> & {
  choice: PracticeState["decisions"][string] | null;
  consentRevision?: number;
};

export type MemberBrief = {
  view: View;
  memberId: string;
  now: string;
  page: number;
  total: number;
  hasMore: boolean;
  items: MemberBriefRow[];
  shiftStops?: { items: ShiftStop[]; more: boolean };
  votes?: { items: RecordedResponse[]; more: boolean };
  consents?: { items: RecordedResponse[]; more: boolean };
  ownerLabels?: Record<string, string>;
  hasPeer?: boolean;
};

type Options = {
  view: View; practices: boolean; commitments: boolean; page?: number; stops?: number; votes?: number;
  consents?: number; actionOwnerIds?: string[];
};
type Tx = Prisma.TransactionClient;
const pageSize = 20;

// A signal suggests a next step. Only the original detail flow can authorize a write.
export function practiceSignal(view: View, state: PracticeState, context: PracticeContext): PracticeSignal | null {
  const { memberId } = context;
  const { leadId, method, phase, decisions } = state;
  const lead = leadId === memberId;
  if (view === "today" && !lead && !state.eligibleIds.includes(memberId)) return null;
  if (phase === "REVIEW") return "REVIEW";
  if (phase !== "OPEN" && phase !== "ACTIVE") return null;
  const blocked = Object.values(decisions).some(vote => vote === "BLOCK" || (method === "CONSENT" && vote !== "YES"));
  if (view === "team") {
    if (method === "SHIFT") return phase === "ACTIVE" ? "COVERED" : "VACANT";
    return phase === "OPEN" && blocked ? "BLOCKED" : phase;
  }
  if (!context.activeIds.includes(memberId)) return null;
  const actions = practiceActions(state, context);
  if (actions.includes("RELEASE")) return "MINE";
  if (actions.includes("CLAIM") && !state.passed.includes(memberId)) return "CLAIM";
  if (actions.includes("QUOTE") && state.amountCents === undefined) return "QUOTE";
  if (actions.includes("ADVISE") && !Object.hasOwn(state.advice, memberId)) return "ADVISE";
  if (actions.includes("RESPOND") && !Object.hasOwn(decisions, memberId)) return "RESPOND";
  if (lead && blocked && phase === "OPEN") return actions.includes("REVISE") ? "REVISE" : "BLOCKED";
  if (actions.includes("DECIDE")) return "DECIDE";
  return null;
}

type Reader = {
  tx: Tx;
  workspaceId: string;
  memberId: string;
  isAdmin: boolean;
  now: string;
  people: Map<string, RosterMember>;
  include: (row: MemberBriefRow) => void;
};

// STOP removes the owner. Only the immediately preceding claim identifies
// whose plans changed. Do not revive a released or revoked assignment.
async function stoppedShifts({ tx, workspaceId, memberId, now, people }: Reader, page: number) {
  const viewer = people.get(memberId);
  if (!viewer) return;
  const limit = 3;
  type Row = Omit<ShiftStop, "endedAt" | "endsAt"> & { endedAt: Date; endsAt: Date };
  const rows = await tx.$queryRaw<Row[]>`
    SELECT s."caseId" AS id, s.version, s."createdAt" AS "endedAt", s."endsAt", s.state->>'title' AS title,
      s.state->>'terms' AS terms, s.state->>'fallback' AS fallback, s.state->>'reason' AS reason
    FROM "PracticeTurn" s
    JOIN "PracticeTurn" c ON c."workspaceId" = s."workspaceId" AND c."caseId" = s."caseId" AND c.version = s.version - 1
    WHERE s."workspaceId" = ${workspaceId} AND s."isCurrent"
      AND s."endsAt" > (${new Date(now)}::timestamptz AT TIME ZONE 'UTC')
      AND s.step->>'kind' = 'STOP' AND s.state->>'phase' = 'STOPPED' AND s.state->>'method' = 'SHIFT'
      AND c.step->>'kind' = 'CLAIM' AND c.state->>'phase' = 'ACTIVE' AND c.state->>'ownerId' = ${memberId}
      AND c.epochs->>${memberId}::text = ${String(viewer.practiceEpoch)}
    ORDER BY s."createdAt" DESC, s."caseId" ASC LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}`;
  if (rows.length === 0 && page === 1) return;
  return { more: rows.length > limit, items: rows.slice(0, limit).map(({ endedAt, endsAt, ...row }) => ({
    ...row, endedAt: endedAt.toISOString(), endsAt: endsAt.toISOString(),
  })) };
}

type PracticeHead = { caseId: string; version: number; state: unknown; epochs: unknown };

function resolvePractice({ memberId, isAdmin, now, people }: Reader, head: PracticeHead) {
  const epochs = head.epochs as Record<string, number>;
  const named = Object.keys(epochs).flatMap(id => people.get(id) ?? []);
  const context = { memberId, isAdmin, activeIds: practiceActiveIds(named, epochs), now };
  return { context, state: effectivePractice(head.state as PracticeState, context) };
}

// Only the current terms can carry a response. Unanswered revisions appear in
// work until they close. Then earlier participants can still find the outcome.
async function recordedResponses(reader: Reader, method: "BALLOT" | "CONSENT", page: number) {
  const { tx, workspaceId, memberId, people } = reader;
  const viewer = people.get(memberId);
  if (!viewer) return;
  const limit = 3;
  const heads = await tx.$queryRaw<PracticeHead[]>`
    SELECT t."caseId", t.version, t.state, t.epochs FROM "PracticeTurn" t
    WHERE t."workspaceId" = ${workspaceId} AND t."isCurrent" AND t.state->>'method' = ${method}
      AND t.epochs->>${memberId}::text = ${String(viewer.practiceEpoch)}
      AND (t.state->'decisions'->>${memberId}::text IS NOT NULL OR (
        t.state->>'method' = 'CONSENT' AND t.state->>'revision' <> '1'
        AND (t.state->>'phase' IN ('STOPPED', 'EXPIRED') OR t."endsAt" <= (${new Date(reader.now)}::timestamptz AT TIME ZONE 'UTC'))
        AND EXISTS (
          SELECT 1 FROM "PracticeTurn" h
          WHERE h."workspaceId" = t."workspaceId" AND h."caseId" = t."caseId"
            AND h."actorMemberId" = ${memberId} AND h.step->>'kind' = 'RESPOND'
        )
      ))
    ORDER BY t."createdAt" DESC, t."caseId" ASC LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}`;
  if (!heads.length && page === 1) return;
  const items = heads.slice(0, limit).map(head => {
    const { phase, title, terms, fallback, endsAt, decisions, revision } = resolvePractice(reader, head).state;
    return { id: head.caseId, version: head.version, title, terms, fallback, endsAt, phase, choice: decisions[memberId] ?? null,
      ...(method === "CONSENT" && { consentRevision: revision }) };
  });
  return { items, more: heads.length > limit };
}

async function collectPractices(reader: Reader, view: View) {
  const { tx, workspaceId, memberId, now, people, include } = reader;
  const personal = view === "today" ? { OR: [
    { state: { path: ["leadId"], equals: memberId } },
    { state: { path: ["eligibleIds"], array_contains: [memberId] } },
  ] } : {};
  let after: { endsAt: Date; caseId: string } | undefined;
  for (;;) {
    const heads = await tx.practiceTurn.findMany({
      where: {
        workspaceId, isCurrent: true, endsAt: { gt: new Date(now) },
        AND: [
          personal,
          { OR: ["OPEN", "ACTIVE", "REVIEW"].map(phase => ({ state: { path: ["phase"], equals: phase } })) },
          ...(after ? [{ OR: [
            { endsAt: { gt: after.endsAt } }, { endsAt: after.endsAt, caseId: { gt: after.caseId } },
          ] }] : []),
        ],
      },
      select: { caseId: true, version: true, state: true, epochs: true, endsAt: true },
      orderBy: [{ endsAt: "asc" }, { caseId: "asc" }], take: 25,
    });
    for (const head of heads) {
      const { state, context } = resolvePractice(reader, head);
      const { activeIds } = context;
      const { phase, method, leadId, ownerId, title, terms, endsAt, fallback, source, amountCents, ceilingCents } = state;
      if (phase !== "OPEN" && phase !== "ACTIVE" && phase !== "REVIEW") continue;
      const signal = practiceSignal(view, state, context);
      if (!signal) continue;
      include({
        kind: "practice", id: head.caseId, version: head.version, method, phase, signal, title, terms, endsAt, fallback, source,
        lead: activeIds.includes(leadId) ? people.get(leadId)?.name ?? null : null,
        owner: ownerId ? people.get(ownerId)?.name ?? null : null,
        ...(method === "CONSENT" && { consentRevision: state.revision }),
        ...(method === "ADVICE" && { amountCents, ceilingCents, quoteRevision: amountCents === undefined ? undefined : state.revision }),
      });
    }
    if (heads.length < 25) break;
    const last = heads[heads.length - 1];
    after = { caseId: last.caseId, endsAt: last.endsAt };
  }
}

type Offer = Summary & { offer: "OFFER" | "COUNTER"; sent: boolean; isOwner: boolean; peerId: string };

async function collectOffers({ tx, workspaceId, memberId, people, include }: Reader) {
  // Closing a negotiation must remove it. Filter kinds only AFTER choosing each
  // thread's newest version. The repeatable snapshot keeps these windows stable.
  for (let skip = 0; ; skip += 100) {
    const heads = await tx.$queryRaw<Offer[]>`
      SELECT "threadId" AS id, version, title, terms, kind AS offer,
        "actorMemberId" = ${memberId} AS sent, "ownerMemberId" = ${memberId} AS "isOwner",
        CASE WHEN "ownerMemberId" = ${memberId} THEN "partnerMemberId" ELSE "ownerMemberId" END AS "peerId"
      FROM (
        SELECT DISTINCT ON ("threadId") "threadId", version, title, terms, kind, "actorMemberId",
          "ownerMemberId", "partnerMemberId", "createdAt"
        FROM "CommitmentTurn"
        WHERE "workspaceId" = ${workspaceId}
          AND ("ownerMemberId" = ${memberId} OR "partnerMemberId" = ${memberId})
        ORDER BY "threadId", version DESC
      ) AS latest
      WHERE kind IN ('OFFER', 'COUNTER')
      ORDER BY "createdAt" DESC, "threadId" ASC LIMIT 100 OFFSET ${skip}`;
    for (const { peerId, sent, ...head } of heads) {
      const peer = people.get(peerId)?.name ?? null;
      include({ kind: "commitment", ...head, peer, signal: !peer ? "PAUSED" : sent ? "WAITING" : "REPLY" });
    }
    if (heads.length < 100) break;
  }
}

const priority: Record<MemberBriefRow["signal"], number> = {
  REPLY: 0, REVIEW: 1, BLOCKED: 1, REVISE: 1,
  QUOTE: 2, ADVISE: 2, RESPOND: 2, DECIDE: 2, VACANT: 2,
  MINE: 3, COVERED: 3, CLAIM: 4, OPEN: 4, ACTIVE: 4, WAITING: 5, PAUSED: 6,
};

export async function getMemberBrief(actor: AppActor, workspaceId: string, opts: Options): Promise<MemberBrief> {
  const page = opts.page ?? 1;
  const stops = opts.stops ?? 1;
  const votesPage = opts.votes ?? 1;
  const consentsPage = opts.consents ?? 1;
  const end = page * pageSize;
  const { view } = opts;
  invariant((view === "today" || view === "team") && Number.isSafeInteger(end) && Number.isInteger(page) && page > 0
    && [stops, votesPage, consentsPage].every(n => Number.isInteger(n) && n > 0 && n <= 100_000)
    && typeof opts.practices === "boolean" && typeof opts.commitments === "boolean",
  400, "INVALID_INPUT", "Invalid brief settings.");
  return prisma.$transaction(async tx => {
    const { memberId, userId } = await requirePracticeParticipant(tx, actor, workspaceId);
    const member = await tx.member.findFirst({
      where: { ...practiceMemberWhere(workspaceId), id: memberId, userId }, select: { role: true },
    });
    invariant(member, 403, "FORBIDDEN", "A direct human membership is required.");
    const now = await practiceNow(tx);
    // Each source is ordered within its priority (earliest deadline or most
    // recent offer). Count all matches, retaining at most the requested prefix.
    const groups = new Map<number, MemberBriefRow[]>();
    let total = 0;
    const include = (row: MemberBriefRow) => {
      total++;
      const rank = priority[row.signal];
      const items = groups.get(rank) ?? [];
      if (items.length < end) items.push(row);
      groups.set(rank, items);
    };
    const offers = view === "today" && opts.commitments;
    const ownerIds = view === "team" ? opts.actionOwnerIds : undefined;
    let ownerLabels: Record<string, string> | undefined;
    let shiftStops: MemberBrief["shiftStops"];
    let votes: MemberBrief["votes"];
    let consents: MemberBrief["consents"];
    let hasPeer: boolean | undefined;
    if (offers || opts.practices || ownerIds?.length) {
      const people = await memberRoster(tx, practiceMemberWhere(workspaceId));
      if (view === "today") hasPeer = people.size > 1;
      if (ownerIds?.length) {
        ownerLabels = Object.fromEntries(ownerIds.flatMap(id => {
          const person = people.get(id);
          return person ? [[id, person.name]] : [];
        }));
      }
      const reader = { tx, workspaceId, memberId, now, isAdmin: member.role === "ADMIN", people, include };
      if (offers) await collectOffers(reader);
      if (opts.practices) await collectPractices(reader, view);
      if (view === "today" && opts.practices) {
        shiftStops = await stoppedShifts(reader, stops);
        votes = await recordedResponses(reader, "BALLOT", votesPage);
        consents = await recordedResponses(reader, "CONSENT", consentsPage);
      }
    }
    const items = Array.from(groups).sort(([a], [b]) => a - b).flatMap(([, rows]) => rows).slice(end - pageSize, end);
    return { view, memberId, now, page, total, hasMore: total > end, items, ...(ownerLabels && { ownerLabels }),
      ...(shiftStops && { shiftStops }), ...(votes && { votes }), ...(consents && { consents }),
      ...(hasPeer !== undefined && { hasPeer }) };
  }, { isolationLevel: "RepeatableRead" });
}
