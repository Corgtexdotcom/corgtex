import { createHash } from "node:crypto";
import { getSupportAuthorizationContext, prisma, type AppActor } from "@corgtex/shared";
import { invariant } from "./errors";
import { practiceSignal } from "./member-brief";
import { memberRoster, type RosterMember } from "./member-roster";
import { resolveSingleModuleAccess } from "./module-access";
import { getModuleByKey } from "./modules";
import { effectivePractice } from "./practice-rules";
import type { PracticeContext, PracticeState } from "./practice-types";
import { practiceActiveIds, practiceMemberWhere, practiceNow, requirePracticeParticipant } from "./practices";

const pageSize = 12;
const batchSize = 48;
type TextFields = Pick<PracticeState, "title" | "terms" | "source" | "fallback">;
type SearchOptions = { query: string; page?: number };
export type PracticeSearchItem = TextFields & Pick<PracticeState, "method" | "phase" | "endsAt"> & {
  caseId: string;
  version: number;
  lead: string | null;
  owner: string | null;
  ceilingCents?: number;
  quoteRevision?: number;
  amountCents?: number;
  rule?: PracticeState["rule"];
  applies: "TERMS" | "FALLBACK";
  signal: ReturnType<typeof practiceSignal>;
};

export type PracticeSearchResult = {
  query: string;
  revision: string;
  now: string;
  nextChangeAt: string | null;
  page: number;
  total: number;
  activeTotal: number;
  hasMore: boolean;
  items: PracticeSearchItem[];
};

// Keep the original record untouched. Search only the fields a member will
// actually see. A vote, old revision, name or private offer cannot cause a hit.
function fold(text: string) {
  return text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");
}

function searchWords(query: string) {
  const words = [...new Set(fold(query).split(/\s+/u).filter(Boolean))].sort();
  invariant(!query.trim() || words.length > 0, 400, "INVALID_INPUT", "Enter a search term.");
  return words;
}

function matchWords(words: string[]) {
  return ({ title, source, terms, fallback }: TextFields) => {
    if (!words.length) return true;
    const text = fold([title, source, terms, fallback].join("\n"));
    return words.every(word => text.includes(word));
  };
}

export function practiceMatcher(query: string) {
  return matchWords(searchWords(query));
}

type Viewer = Pick<PracticeContext, "memberId" | "isAdmin" | "now">;
type Head = { caseId: string; version: number; state: unknown; epochs: unknown };

function resolve(head: Head, viewer: Viewer, roster: Map<string, RosterMember>) {
  const epochs = head.epochs as Record<string, number>;
  const participants = Object.keys(epochs).flatMap(id => roster.get(id) ?? []);
  const context = { ...viewer, activeIds: practiceActiveIds(participants, epochs) };
  return { context, state: effectivePractice(head.state as PracticeState, context) };
}

function summarize(head: Head, viewer: Viewer, roster: Map<string, RosterMember>): PracticeSearchItem {
  const { context, state } = resolve(head, viewer, roster);
  const { title, terms, source, fallback, method, phase, endsAt, leadId, ownerId } = state;
  const name = (id?: string) => id && context.activeIds.includes(id) ? roster.get(id)?.name ?? null : null;
  const team = practiceSignal("team", state, context);
  const signal = practiceSignal("today", state, context) ?? (team === "REVIEW" || team === "BLOCKED" ? team : null);
  return {
    caseId: head.caseId, version: head.version, title, terms, source, fallback, method, phase, endsAt,
    lead: name(leadId), owner: phase === "ACTIVE" ? name(ownerId) : null,
    applies: phase === "ACTIVE" ? "TERMS" : "FALLBACK", signal,
    ...(method === "ADVICE" && {
      ceilingCents: state.ceilingCents, amountCents: state.amountCents,
      quoteRevision: state.amountCents === undefined ? undefined : state.revision,
    }),
    ...(method === "BALLOT" && { rule: state.rule }),
  };
}

export async function searchPractices(
  actor: AppActor, workspaceId: string, options: SearchOptions,
): Promise<PracticeSearchResult> {
  invariant(process.env.CORGTEX_MEMBER_HOME === "1" && process.env.CORGTEX_PRACTICES === "1",
    404, "NOT_FOUND", "Practice search is unavailable.");
  const { query, page = 1 } = options;
  invariant(typeof query === "string" && query.length <= 160 && Number.isSafeInteger(page)
    && page > 0 && Number.isSafeInteger(page * pageSize), 400, "INVALID_INPUT", "Check the search terms or page.");
  const words = searchWords(query);
  const match = matchWords(words);

  return prisma.$transaction(async tx => {
    const { memberId, userId } = await requirePracticeParticipant(tx, actor, workspaceId);
    const where = practiceMemberWhere(workspaceId);
    const member = await tx.member.findFirst({ where: { ...where, id: memberId, userId }, select: { role: true } });
    invariant(member && !getSupportAuthorizationContext()?.origin, 403, "FORBIDDEN", "Direct membership required.");
    const actions = getModuleByKey("actions");
    invariant(actions && await resolveSingleModuleAccess({
      workspaceId, memberId, role: member.role, module: actions, db: tx,
    }) !== "none", 403, "FORBIDDEN", "Work is unavailable.");

    const roster = await memberRoster(tx, where);
    const now = await practiceNow(tx);
    const viewer = { memberId, isAdmin: member.role === "ADMIN", now };
    // Hash every matching case in stable ID order, independent of the requested
    // page. A claim can move the last match to page one without changing the
    // total. Expiry and membership changes can move it without a new version.
    const digest = createHash("sha256").update(JSON.stringify([workspaceId, memberId, userId, words]));
    // Keep just the sort keys for matches across batches. Resolving expiry
    // and revoked assignments before ranking prevents obsolete claims from
    // displacing currently effective records. Ranking never decides precedence.
    const hits: { caseId: string; rank: number; openedAt: string }[] = [];
    const select = { caseId: true, version: true, state: true, epochs: true } as const;
    const current = { workspaceId, isCurrent: true };
    let last = "";
    let seen = 0;
    let activeTotal = 0;
    let nextChangeAt: string | null = null;
    for (;;) {
      const heads = await tx.practiceTurn.findMany({
        where: { ...current, caseId: { gt: last } }, orderBy: { caseId: "asc" }, select, take: batchSize,
      });
      seen += heads.length;
      for (const head of heads) {
        if (!match(head.state as PracticeState)) continue;
        const { state, context } = resolve(head, viewer, roster);
        const { phase, openedAt, endsAt, leadId, ownerId } = state;
        digest.update(JSON.stringify([
          head.caseId, head.version, phase, openedAt, context.activeIds.sort(),
          context.activeIds.includes(leadId) ? roster.get(leadId)?.name : null,
          ownerId ? roster.get(ownerId)?.name : null,
        ]));
        if (phase === "ACTIVE") activeTotal++;
        if ((phase === "ACTIVE" || phase === "OPEN" || phase === "REVIEW") && endsAt > now
          && (nextChangeAt === null || endsAt < nextChangeAt)) nextChangeAt = endsAt;
        hits.push({ caseId: head.caseId, openedAt, rank: phase === "ACTIVE" ? 0 : phase === "OPEN" || phase === "REVIEW" ? 1 : 2 });
      }
      if (heads.length < batchSize) break;
      last = heads[heads.length - 1].caseId;
    }
    const opened = await tx.practiceTurn.count({ where: { workspaceId, version: 1 } });
    invariant(opened === seen, 409, "INVALID_STATE", "Cannot load the complete practice directory.");
    // Stable sort leaves equal dates in case ID order. A later response
    // cannot make a case appear to have been opened more recently.
    hits.sort((a, b) => a.rank - b.rank || b.openedAt.localeCompare(a.openedAt));
    const end = page * pageSize;
    const ids = hits.slice(end - pageSize, end).map(hit => hit.caseId);
    const records = ids.length ? await tx.practiceTurn.findMany({ where: { ...current, caseId: { in: ids } }, select }) : [];
    const byId = new Map(records.map(row => [row.caseId, row]));
    invariant(byId.size === ids.length, 409, "INVALID_STATE", "Cannot load the complete results page.");
    const items = ids.map(id => summarize(byId.get(id)!, viewer, roster));
    return { query: query.trim(), revision: digest.digest("hex"), now, nextChangeAt, page,
      total: hits.length, activeTotal, hasMore: hits.length > end, items };
  }, { isolationLevel: "RepeatableRead" });
}
