export const BRAIN_ARTICLE_TYPES = [
  "PRODUCT",
  "ARCHITECTURE",
  "PROCESS",
  "RUNBOOK",
  "DECISION",
  "TEAM",
  "PERSON",
  "CUSTOMER",
  "INCIDENT",
  "PROJECT",
  "INTEGRATION",
  "PATTERN",
  "STRATEGY",
  "CULTURE",
  "GLOSSARY",
  "DIGEST",
] as const;

export type BrainArticleTypeValue = typeof BRAIN_ARTICLE_TYPES[number];
export type BrainRange = "30d" | "90d" | "all";

export type BrainSearchParams = Record<string, string | string[] | undefined>;

export type BrainActorSummary = {
  kind: "agent" | "user";
};

export type BrainMembershipSummary = {
  id?: string | null;
  role?: string | null;
} | null | undefined;

export type BrainArticleDirectoryItem = {
  id: string;
  slug: string;
  title: string;
  type: string;
  authority: string;
  bodyMd: string;
  ownerMemberId?: string | null;
  ownerMember?: {
    user: {
      displayName?: string | null;
      email: string;
    };
  } | null;
  isPrivate?: boolean;
  createdAt?: Date | string;
  updatedAt: Date | string;
  _count?: {
    backlinksTo?: number;
    discussions?: number;
  };
};

export type BrainTimedRecord = {
  recordedAt?: Date | string;
  createdAt?: Date | string;
};

export type BrainSearchResultLike = {
  sourceId: string;
  sourceType: string;
};

export type ResolvedBrainSearchResult<T extends BrainSearchResultLike> = T & {
  articleSlug: string | null;
  meetingId: string | null;
};

export type BrainSearchDisplayResult = {
  sourceType: string;
  sourceId: string;
  title: string | null;
  snippet: string;
  articleSlug: string | null;
  meetingId: string | null;
};

export type BrainSearchSourceGroup = {
  key: string;
  sourceType: "MEETING" | "BRAIN_ARTICLE" | "DOCUMENT";
  sourceId: string;
  title: string | null;
  articleSlug: string | null;
  meetingId: string | null;
  passages: Array<{ chunkId: string; chunkIndex: number; snippet: string }>;
};

export type BrainTypeCount = {
  type: string;
  count: number;
};

export type BrainTypeSummary<T extends BrainArticleDirectoryItem> = BrainTypeCount & {
  sampleArticles: T[];
  remainingCount: number;
};

export type BrainIndexState<TArticle extends BrainArticleDirectoryItem, TMeeting extends BrainTimedRecord, TDocument extends BrainTimedRecord> = {
  query: string;
  question: string;
  range: BrainRange;
  selectedType: BrainArticleTypeValue | null;
  typeCounts: BrainTypeCount[];
  visibleArticles: TArticle[];
  typeSummaries: Array<BrainTypeSummary<TArticle>>;
  meetings: TMeeting[];
  documents: TDocument[];
};

const TYPE_ORDER = new Map<string, number>(BRAIN_ARTICLE_TYPES.map((type, index) => [type, index]));

function firstSearchParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export function normalizeBrainRange(value: string | string[] | undefined): BrainRange {
  const candidate = firstSearchParam(value);
  if (candidate === "90d" || candidate === "all") return candidate;
  return "30d";
}

export function normalizeBrainArticleType(value: string | string[] | undefined): BrainArticleTypeValue | null {
  const candidate = firstSearchParam(value);
  return BRAIN_ARTICLE_TYPES.includes(candidate as BrainArticleTypeValue)
    ? candidate as BrainArticleTypeValue
    : null;
}

export function normalizeBrainIndexSearch(searchParams: BrainSearchParams) {
  return {
    query: firstSearchParam(searchParams.q) ?? "",
    question: firstSearchParam(searchParams.question) ?? "",
    range: normalizeBrainRange(searchParams.range),
    selectedType: normalizeBrainArticleType(searchParams.type),
  };
}

export function getBrainRangeCutoff(range: BrainRange, now = new Date()) {
  if (range === "all") return null;

  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - (range === "90d" ? 90 : 30));
  return cutoff;
}

export function filterBrainRecordsByRange<T extends BrainTimedRecord>(
  records: T[],
  range: BrainRange,
  key: "recordedAt" | "createdAt",
  now = new Date(),
) {
  const cutoff = getBrainRangeCutoff(range, now);
  if (!cutoff) return records;

  return records.filter((record) => {
    const value = record[key];
    if (!value) return false;
    return new Date(value).getTime() >= cutoff.getTime();
  });
}

export function canManageBrainArticle(
  actor: BrainActorSummary,
  membership: BrainMembershipSummary,
  article: { ownerMemberId?: string | null },
) {
  return actor.kind === "agent"
    || membership?.role === "ADMIN"
    || (Boolean(article.ownerMemberId) && article.ownerMemberId === membership?.id);
}

export function buildBrainTypeCounts<T extends { type: string }>(articles: T[]): BrainTypeCount[] {
  const counts = new Map<string, number>();

  for (const article of articles) {
    counts.set(article.type, (counts.get(article.type) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort(compareBrainTypeCounts);
}

export function filterBrainArticlesByType<T extends { type: string }>(
  articles: T[],
  selectedType: string | null | undefined,
) {
  if (!selectedType) return articles;
  return articles.filter((article) => article.type === selectedType);
}

export function buildBrainTypeSummaries<T extends BrainArticleDirectoryItem>(
  articles: T[],
  sampleSize = 3,
): Array<BrainTypeSummary<T>> {
  const grouped = new Map<string, T[]>();

  for (const article of articles) {
    const group = grouped.get(article.type) ?? [];
    group.push(article);
    grouped.set(article.type, group);
  }

  return [...grouped.entries()]
    .map(([type, typeArticles]) => ({
      type,
      count: typeArticles.length,
      sampleArticles: typeArticles.slice(0, sampleSize),
      remainingCount: Math.max(0, typeArticles.length - sampleSize),
    }))
    .sort(compareBrainTypeCounts);
}

export function resolveBrainSearchResults<T extends BrainSearchResultLike>(
  results: T[],
  articles: Array<{ id: string; slug: string }>,
  meetings: Array<{ id: string }> = [],
): Array<ResolvedBrainSearchResult<T>> {
  const slugById = new Map(articles.map((article) => [article.id, article.slug]));
  const slugSet = new Set(articles.map((article) => article.slug));
  const meetingIds = new Set(meetings.map((meeting) => meeting.id));

  return results.map((result) => ({
    ...result,
    articleSlug: result.sourceType === "BRAIN_ARTICLE"
      ? slugById.get(result.sourceId) ?? (slugSet.has(result.sourceId) ? result.sourceId : null)
      : null,
    meetingId: result.sourceType === "MEETING" && meetingIds.has(result.sourceId)
      ? result.sourceId
      : null,
  }));
}

export function getBrainSearchMeetingIds<T extends BrainSearchResultLike>(results: T[]) {
  return [...new Set(results.filter((result) => result.sourceType === "MEETING")
    .map((result) => result.sourceId))];
}

export function toBrainSearchDisplayResult<T extends BrainSearchResultLike & {
  title: string | null;
  snippet: string;
}>(result: ResolvedBrainSearchResult<T>): BrainSearchDisplayResult {
  if (result.sourceType === "MEETING" && !result.meetingId) {
    return { sourceType: "MEETING", sourceId: "", title: null, snippet: "", articleSlug: null, meetingId: null };
  }

  return {
    sourceType: result.sourceType,
    sourceId: result.sourceId,
    title: result.title,
    snippet: result.snippet,
    articleSlug: result.articleSlug,
    meetingId: result.meetingId,
  };
}

export function isAvailableBrainSource<T extends ResolvedBrainSearchResult<BrainSearchResultLike>>(
  source: T,
  visibleDocumentIds: ReadonlySet<string>,
): source is T & { sourceType: BrainSearchSourceGroup["sourceType"] } {
  if (!source.sourceId) return false;
  if (source.sourceType === "MEETING") return source.meetingId === source.sourceId;
  if (source.sourceType === "BRAIN_ARTICLE") return Boolean(source.articleSlug);
  return source.sourceType === "DOCUMENT" && visibleDocumentIds.has(source.sourceId);
}

export function brainSourceHref(workspaceId: string, source: ResolvedBrainSearchResult<BrainSearchResultLike>) {
  if (source.sourceType === "MEETING" && source.meetingId) {
    return `/workspaces/${workspaceId}/meetings/${encodeURIComponent(source.meetingId)}`;
  }
  if (source.sourceType === "BRAIN_ARTICLE" && source.articleSlug) {
    return `/workspaces/${workspaceId}/brain/${encodeURIComponent(source.articleSlug)}`;
  }
  return null;
}

/** Preserve retrieval order; only validated, currently visible sources may identify a group. */
export function groupBrainSearchResults<T extends BrainSearchResultLike & {
  chunkId: string;
  chunkIndex: number;
  title: string | null;
  snippet: string;
}>(
  results: Array<ResolvedBrainSearchResult<T>>,
  visibleDocumentIds: ReadonlySet<string>,
): { groups: BrainSearchSourceGroup[]; hasUnavailableSources: boolean } {
  const groups = new Map<string, BrainSearchSourceGroup>();
  const seenChunks = new Set<string>();
  let hasUnavailableSources = false;

  for (const result of results) {
    if (!isAvailableBrainSource(result, visibleDocumentIds)) {
      hasUnavailableSources = true;
      continue;
    }
    if (seenChunks.has(result.chunkId)) continue;
    seenChunks.add(result.chunkId);

    const { sourceType } = result;
    const key = `${sourceType}:${result.sourceId}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        sourceType,
        sourceId: result.sourceId,
        title: result.title,
        articleSlug: result.articleSlug,
        meetingId: result.meetingId,
        passages: [],
      };
      groups.set(key, group);
    }
    if (!group.title && result.title) group.title = result.title;
    group.passages.push({ chunkId: result.chunkId, chunkIndex: result.chunkIndex, snippet: result.snippet });
  }

  return { groups: [...groups.values()], hasUnavailableSources };
}

export function getUnresolvedBrainSearchArticleRefs<T extends BrainSearchResultLike>(
  results: T[],
  articles: Array<{ id: string; slug: string }>,
) {
  const articleIds = new Set(articles.map((article) => article.id));
  const articleSlugs = new Set(articles.map((article) => article.slug));
  const unresolvedRefs = new Set<string>();

  for (const result of results) {
    if (result.sourceType !== "BRAIN_ARTICLE") continue;
    if (articleIds.has(result.sourceId) || articleSlugs.has(result.sourceId)) continue;
    unresolvedRefs.add(result.sourceId);
  }

  return [...unresolvedRefs];
}

export function buildBrainIndexHref(params: {
  query?: string;
  question?: string;
  range?: BrainRange;
  type?: string | null;
}) {
  const query = new URLSearchParams();

  if (params.query?.trim()) query.set("q", params.query.trim());
  if (params.question?.trim()) query.set("question", params.question.trim());
  if (params.range && params.range !== "30d") query.set("range", params.range);
  if (params.type) query.set("type", params.type);

  const serialized = query.toString();
  return serialized ? `?${serialized}` : "?";
}

export function buildBrainIndexState<
  TArticle extends BrainArticleDirectoryItem,
  TMeeting extends BrainTimedRecord,
  TDocument extends BrainTimedRecord,
>(params: {
  articles: TArticle[];
  meetings: TMeeting[];
  documents: TDocument[];
  searchParams: BrainSearchParams;
  typeCounts?: BrainTypeCount[];
  now?: Date;
}): BrainIndexState<TArticle, TMeeting, TDocument> {
  const normalized = normalizeBrainIndexSearch(params.searchParams);

  return {
    ...normalized,
    typeCounts: params.typeCounts
      ? params.typeCounts.filter((entry) => entry.count > 0).sort(compareBrainTypeCounts)
      : buildBrainTypeCounts(params.articles),
    visibleArticles: filterBrainArticlesByType(params.articles, normalized.selectedType),
    typeSummaries: buildBrainTypeSummaries(params.articles),
    meetings: filterBrainRecordsByRange(params.meetings, normalized.range, "recordedAt", params.now),
    documents: filterBrainRecordsByRange(params.documents, normalized.range, "createdAt", params.now),
  };
}

function compareBrainTypeCounts(left: BrainTypeCount, right: BrainTypeCount) {
  const countDelta = right.count - left.count;
  if (countDelta !== 0) return countDelta;

  const leftOrder = TYPE_ORDER.get(left.type) ?? Number.MAX_SAFE_INTEGER;
  const rightOrder = TYPE_ORDER.get(right.type) ?? Number.MAX_SAFE_INTEGER;
  if (leftOrder !== rightOrder) return leftOrder - rightOrder;

  return left.type.localeCompare(right.type);
}
