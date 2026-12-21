import React from "react";
import { boundedCountLabel } from "@/lib/bounded-count-label";
import { BrainTypeCountFilters } from "./BrainTypeCountFilters";
import { brainArticleVisibility, listBrainArticleTypeCounts, listBrainPendingSourceCount } from "./article-type-counts";
import { listArticles, readableArtifactIds, requireWorkspaceMembership, listMeetingDirectory, listDocumentDirectory, resolveKnowledgeAccessDomains } from "@corgtex/domain";
import { answerKnowledgeQuestion, searchIndexedKnowledge } from "@corgtex/knowledge";
import { prisma } from "@corgtex/shared";
import type { AppActor } from "@corgtex/shared";
import { requirePageActor } from "@/lib/auth";
import { createArticleAction, publishArticleAction, returnArticleToDraftAction } from "./actions";
import { getTranslations } from "next-intl/server";
import { MarkdownEditor } from "@/lib/components/MarkdownEditor";
import { MarkdownExcerpt } from "@/lib/components/MarkdownRenderer";
import Link from "next/link";
import { KnowledgeFileUploader } from "../KnowledgeFileUploader";
import { BrainSearchResults } from "./BrainSearchResults";
import { listLinkableBrainSearchDocumentRefs } from "./search-document-refs";
import { listLinkableBrainSearchMeetingRefs } from "./search-meeting-refs";
import {
  BRAIN_ARTICLE_TYPES,
  getBrainRangeCutoff,
  brainSourceHref,
  buildBrainIndexHref,
  buildBrainIndexState,
  canManageBrainArticle,
  getUnresolvedBrainSearchArticleRefs,
  groupBrainSearchResults,
  isAvailableBrainSource,
  normalizeBrainIndexSearch,
  resolveBrainSearchResults,
} from "./view-model";

export const dynamic = "force-dynamic";

const CREATABLE_ARTICLE_TYPES = BRAIN_ARTICLE_TYPES.filter((type) => type !== "DIGEST");

export default async function BrainPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceId } = await params;
  const actor = await requirePageActor();
  const membership = await requireWorkspaceMembership({ actor, workspaceId });
  const t = await getTranslations("brain");
  const resolvedSearch = searchParams ? await searchParams : {};
  const normalizedSearch = normalizeBrainIndexSearch(resolvedSearch);
  const now = new Date();
  const documentCursor = Array.isArray(resolvedSearch.documentCursor) ? resolvedSearch.documentCursor[0] : resolvedSearch.documentCursor;
  const createdFrom = getBrainRangeCutoff(normalizedSearch.range, now) ?? undefined;
  const provisionalQuery = normalizedSearch.query;
  const provisionalQuestion = normalizedSearch.question;
  const accessDomains = provisionalQuery.trim() || provisionalQuestion.trim()
    ? await resolveKnowledgeAccessDomains(actor, workspaceId)
    : [];

  const [{ items: articles }, articleTypeCounts, pendingSources, searchResults, answer, meetingDirectory, documentDirectory] = await Promise.all([
    listArticles(actor, {
      workspaceId,
      take: 500,
      ...(normalizedSearch.selectedType ? { type: normalizedSearch.selectedType } : {}),
    }),
    listBrainArticleTypeCounts({ workspaceId, actor, membership }),
    listBrainPendingSourceCount({ workspaceId, actor, membership }),
    provisionalQuery.trim()
      ? searchIndexedKnowledge({ actor, workspaceId, query: provisionalQuery, limit: 12, accessDomains, sourceTypes: ["BRAIN_ARTICLE", "DOCUMENT", "MEETING"] })
      : Promise.resolve([]),
    provisionalQuestion.trim()
      ? answerKnowledgeQuestion({ actor, workspaceId, question: provisionalQuestion, limit: 4, accessDomains, sourceTypes: ["BRAIN_ARTICLE", "DOCUMENT", "MEETING"] })
      : Promise.resolve(null),
    listMeetingDirectory(actor, workspaceId, { status: "COMPLETED" }, meeting => ({ id: meeting.id, title: meeting.title, source: meeting.source, recordedAt: meeting.recordedAt }))
      .then(result => ({ ...result, items: result.items.sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime() || a.id.localeCompare(b.id)) })),
    listDocumentDirectory(actor, workspaceId, { createdFrom, cursor: documentCursor }),
  ]);

  const allMeetings = meetingDirectory.items;
  const allDocuments = documentDirectory.items;
  const directoryCount = (count: number, complete: boolean) => boundedCountLabel({ count, complete });

  const {
    query,
    question,
    range,
    selectedType,
    typeCounts,
    visibleArticles,
    typeSummaries,
    meetings,
    documents,
  } = buildBrainIndexState({
    articles,
    now,
    meetings: allMeetings,
    documents: allDocuments,
    searchParams: resolvedSearch,
    typeCounts: articleTypeCounts.counts,
  });
  // Resolve search hits and citations together. An answer can be requested without a search.
  const sources = [...searchResults, ...(answer?.citations ?? [])];
  const [additionalArticles, meetingRefs, documentRefs] = await Promise.all([
    listSearchResultArticleRefs({ workspaceId, actor, membership, results: sources, visibleArticleRefs: articles }),
    listLinkableBrainSearchMeetingRefs({ actor, workspaceId, results: sources }),
    listLinkableBrainSearchDocumentRefs({ actor, workspaceId, results: sources }),
  ]);
  const articleRefs = [...articles, ...additionalArticles];
  const documentIds = new Set(documentRefs.map(document => document.id));
  const groupedSearchResults = groupBrainSearchResults(
    resolveBrainSearchResults(searchResults, articleRefs, meetingRefs),
    documentIds,
  );
  // Keep passage numbers intact, including multiple citations of one source.
  const citations = resolveBrainSearchResults(answer?.citations ?? [], articleRefs, meetingRefs);
  const sourcesAvailable = citations.every(citation => isAvailableBrainSource(citation, documentIds));
  const sourceLabels = {
    MEETING: t("searchSourceMeeting"),
    BRAIN_ARTICLE: t("searchSourceArticle"),
    DOCUMENT: t("searchSourceDocument"),
  };

  const totalArticleLabel = boundedCountLabel({count:articleTypeCounts.counts.reduce((sum,row)=>sum+row.count,0),complete:articleTypeCounts.complete});
  const filterHref = (type: string | null) => buildBrainIndexHref({ query, question, range, type });
  const rawDocumentPage = Array.isArray(resolvedSearch.documentPage) ? resolvedSearch.documentPage[0] : resolvedSearch.documentPage;
  const documentPageCount = Math.max(1, Math.ceil(documents.length / 10));
  const requestedDocumentPage = rawDocumentPage && /^\d+$/.test(rawDocumentPage) && Number.isSafeInteger(Number(rawDocumentPage)) ? Number(rawDocumentPage) : 1;
  const documentPage = Math.min(documentPageCount, Math.max(1, requestedDocumentPage));
  const documentWindowHref = (cursor: string | null, page = 1) => {
    const href = buildBrainIndexHref({ query, question, range, type: selectedType });
    const params = new URLSearchParams(href.split("?")[1] ?? "");
    if (cursor) params.set("documentCursor", cursor);
    if (page > 1) params.set("documentPage", String(page));
    return `?${params}`;
  };
  const rangeHref = (nextRange: "30d" | "90d" | "all") => buildBrainIndexHref({ query, question, range: nextRange, type: selectedType });

  return (
    <div className="brain-page">
      <div className="nr-masthead brain-masthead">
        <div className="brain-masthead-row">
          <h1>{t("title")}</h1>
          <span className="brain-masthead-meta">
            {t("stats", { articles: totalArticleLabel, meetings: directoryCount(allMeetings.length, meetingDirectory.complete) })}
          </span>
        </div>
      </div>

      <p className="nr-item-meta">
        {t("meetingUploadGuidance")}{" "}
        <Link href={`/workspaces/${workspaceId}/meetings`}>{t("openMeetings")}</Link>
      </p>

      <KnowledgeFileUploader workspaceId={workspaceId} defaultSource="brain-upload" />

      <section className="brain-stat-strip" aria-label={t("statusTitle")}>
        <div className="brain-stat-card">
          <strong>{totalArticleLabel}</strong>
          <span>{t("totalArticles")}</span>
        </div>
        <div className="brain-stat-card">
          <strong>{boundedCountLabel({count:typeCounts.length,complete:articleTypeCounts.complete})}</strong>
          <span>{t("articleTypes")}</span>
        </div>
        <div className="brain-stat-card">
          <strong>{boundedCountLabel(pendingSources)}</strong>
          <span>{t("pendingSources")}</span>
        </div>
      </section>

      {(!articleTypeCounts.complete || !pendingSources.complete) && <p className="nr-item-meta" role="status">{t("countWindowLimited")}</p>}

      <section className="brain-top-grid">
        <div className="brain-top-panel">
          <h2 className="nr-section-header">{t("searchBrain")}</h2>
          <form method="GET" className="brain-search-form">
            {selectedType && <input type="hidden" name="type" value={selectedType} />}
            {range !== "30d" && <input type="hidden" name="range" value={range} />}
            <input
              name="q"
              aria-label={t("searchBrain")}
              defaultValue={query}
              placeholder={t("searchPlaceholder")}
            />
          </form>

          {query.trim() && (
            <BrainSearchResults
              groups={groupedSearchResults.groups}
              rawResultCount={searchResults.length}
              hasUnavailableSources={groupedSearchResults.hasUnavailableSources}
              workspaceId={workspaceId}
              labels={{
                results: t("results"),
                noResults: t("searchNoResults"),
                noAvailableSources: t("searchNoAvailableSources"),
                someSourcesUnavailable: t("searchSomeSourcesUnavailable"),
                coverageNote: t("searchCoverageNote"),
                unavailableSource: t("unlinkedSearchResult"),
                sourceType: sourceLabels,
                passagesShown: (count) => t("searchPassagesShown", { count }),
                morePassages: (count) => t("searchMorePassages", { count }),
              }}
            />
          )}
        </div>

        <div className="brain-top-panel">
          <h2 className="nr-section-header">{t("askAgent")}</h2>
          <form method="GET" className="brain-ask-form">
            {query && <input type="hidden" name="q" value={query} />}
            {selectedType && <input type="hidden" name="type" value={selectedType} />}
            {range !== "30d" && <input type="hidden" name="range" value={range} />}
            <textarea
              name="question"
              aria-label={t("askAgent")}
              defaultValue={question}
              placeholder={t("askPlaceholder")}
              rows={3}
            />
            <button type="submit">{t("synthesizeAnswer")}</button>
          </form>

          {answer && (
            <div className="brain-answer">
              <div className="brain-answer-title">{t("agentSynthesis")}</div>
              <p>{sourcesAvailable ? answer.answer : t("answerSourceUnavailable")}</p>

              {sourcesAvailable && citations.length > 0 && (
                <div className="brain-answer-citations">
                  <div className="brain-citation-label">{t("sourcesUsed")}</div>
                  {citations.map((citation, index) => {
                    const href = brainSourceHref(workspaceId, citation);
                    const title = citation.title?.trim() || sourceLabels[citation.sourceType];
                    return (
                      <div key={citation.chunkId} className="brain-citation">
                        <strong>
                          [{index + 1}] {href ? <a href={href}>{title}</a> : title}
                        </strong>
                        <span>{citation.snippet}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="brain-content-grid">
        <div className="brain-directory">
          <div className="brain-directory-header">
            <div>
              <h2 className="nr-section-header">{t("fullDirectory")}</h2>
            </div>
          </div>

          <BrainTypeCountFilters counts={typeCounts} complete={articleTypeCounts.complete} types={BRAIN_ARTICLE_TYPES}
            selectedType={selectedType} href={filterHref}
            labels={{all:t("all"),filter:t("typeFilter"),limited:t("typeCountWindowLimited")}} />

          {visibleArticles.length > 0 ? (
            <div className="brain-article-list">
              {visibleArticles.map((article) => {
                const canManage = canManageBrainArticle(actor, membership, article);
                const owner = article.ownerMember
                  ? (article.ownerMember.user.displayName ?? article.ownerMember.user.email)
                  : null;

                return (
                  <article key={article.id} className="item brain-article-row">
                    <div className="brain-article-row-head">
                      <div className="brain-article-title-block">
                        <a href={`/workspaces/${workspaceId}/brain/${article.slug}`} className="brain-article-title">
                          {article.isPrivate && <span title={t("privateDraft")} className="brain-private-marker">◆</span>}
                          {article.title}
                        </a>
                        <div className="brain-article-tags">
                          <span className="tag neutral">{article.type}</span>
                          <span className={authorityTagClass(article.authority)}>{authorityLabel(article.authority, t)}</span>
                        </div>
                      </div>
                    </div>

                    <MarkdownExcerpt markdown={article.bodyMd} maxLength={140} as="div" className="brain-article-excerpt" />

                    <div className="brain-article-meta">
                      <span>{t("updatedDate", { date: new Date(article.updatedAt).toLocaleDateString() })}</span>
                      {owner && <span>{t("ownedBy", { name: owner })}</span>}
                      {article._count?.backlinksTo ? <span>{t("backlinksCount", { count: article._count.backlinksTo })}</span> : null}
                      {article._count?.discussions ? <span>{t("discussionsCount", { count: article._count.discussions })}</span> : null}
                    </div>

                    {canManage && (
                      <div className="item-actions">
                        {article.isPrivate && article.authority === "DRAFT" && (
                          <form action={publishArticleAction}>
                            <input type="hidden" name="workspaceId" value={workspaceId} />
                            <input type="hidden" name="slug" value={article.slug} />
                            <button type="submit" className="secondary small">{t("open")}</button>
                          </form>
                        )}
                        {!article.isPrivate && (
                          <form action={returnArticleToDraftAction}>
                            <input type="hidden" name="workspaceId" value={workspaceId} />
                            <input type="hidden" name="slug" value={article.slug} />
                            <button type="submit" className="secondary small">{t("returnToDraft")}</button>
                          </form>
                        )}
                        {article.authority === "DRAFT" && (
                          <a href={`/workspaces/${workspaceId}/brain/${article.slug}/edit`} className="secondary small">{t("edit")}</a>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="brain-empty">
              <p>{articles.length === 0 ? t("noArticles") : t("noArticlesForFilter")}</p>
            </div>
          )}
        </div>

        <aside className="brain-rail">
          <section className="brain-rail-section">
            <h2 className="nr-section-header">{t("typeSummaries")}</h2>
            {typeSummaries.length > 0 ? (
              <div className="brain-type-summary-list">
                {typeSummaries.map((summary) => (
                  <div key={summary.type} className="brain-type-summary">
                    <div className="brain-type-summary-head">
                      <strong>{summary.type}</strong>
                      <span className="tag neutral">{summary.count}</span>
                    </div>
                    <ul>
                      {summary.sampleArticles.map((article) => (
                        <li key={article.id}>
                          <a href={`/workspaces/${workspaceId}/brain/${article.slug}`}>{article.title}</a>
                        </li>
                      ))}
                    </ul>
                    {summary.remainingCount > 0 && (
                      <a className="nr-link" href={filterHref(summary.type)}>{t("viewMore", { count: summary.remainingCount })}</a>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="nr-meta">{t("noArticles")}</p>
            )}
          </section>

          <section className="brain-rail-section">
            <div className="brain-rail-heading">
              <h2 className="nr-section-header">{t("rawIndex")}</h2>
              <div className="brain-range-links">
                <a href={rangeHref("30d")} className={range === "30d" ? "active" : undefined}>30d</a>
                <a href={rangeHref("90d")} className={range === "90d" ? "active" : undefined}>90d</a>
                <a href={rangeHref("all")} className={range === "all" ? "active" : undefined}>{t("all")}</a>
              </div>
            </div>

            {(!meetingDirectory.complete || !documentDirectory.complete) && <p className="nr-item-meta" role="status">{t("directoryWindowLimited")}</p>}

            <div className="brain-raw-section">
              <h3>{t("meetings", { count: directoryCount(meetings.length, meetingDirectory.complete) })}</h3>
              <div className="brain-raw-list">
                {meetings.slice(0, 20).map((meeting) => (
                  <a key={meeting.id} href={`/workspaces/${workspaceId}/meetings`} className="brain-raw-item">
                    <strong>{meeting.title || t("untitledSourceMeeting", { source: meeting.source })}</strong>
                    <span>{new Date(meeting.recordedAt).toLocaleDateString()}</span>
                  </a>
                ))}
                {meetings.length > 20 && <a href={`/workspaces/${workspaceId}/meetings`} className="nr-link">{t("viewMore", { count: meetings.length - 20 })}</a>}
              </div>
            </div>

            <div className="brain-raw-section">
              <h3>{t("documents", { count: directoryCount(documents.length, documentDirectory.complete) })}</h3>
              <div className="brain-raw-list">
                {documents.slice((documentPage - 1) * 10, documentPage * 10).map((document) => (
                  <div key={document.id} className="brain-raw-item">
                    <strong>{document.title}</strong>
                    <span>{new Date(document.createdAt).toLocaleDateString()} · {document.source}</span>
                  </div>
                ))}
              </div>
              <div className="actions-inline">
                {documentPage > 1 && <Link href={documentWindowHref(documentCursor ?? null, documentPage - 1)}>{t("directoryPreviousPage")}</Link>}
                {documentPage < documentPageCount && <Link href={documentWindowHref(documentCursor ?? null, documentPage + 1)}>{t("directoryNextPage")}</Link>}
                {documentCursor && <Link href={documentWindowHref(null)}>{t("directoryFirstWindow")}</Link>}
                {documentDirectory.nextCursor && <Link href={documentWindowHref(documentDirectory.nextCursor)}>{t("directoryNextWindow")}</Link>}
              </div>
            </div>
          </section>

          <section className="brain-create-panel">
            <h2>{t("createArticle")}</h2>
            <form action={createArticleAction} className="brain-create-form">
              <input type="hidden" name="workspaceId" value={workspaceId} />
              <input name="title" required placeholder={t("articleTitle")} />
              <div className="brain-field-grid">
                <select name="type" aria-label={t("labelType")}>
                  {CREATABLE_ARTICLE_TYPES.map((type) => (
                    <option key={type} value={type}>{type}</option>
                  ))}
                </select>
                <select name="authority" aria-label={t("labelAuthority")}>
                  <option value="DRAFT">{t("authorityDraft")}</option>
                  <option value="REFERENCE">{t("authorityReference")}</option>
                  <option value="AUTHORITATIVE">{t("authorityAuthoritative")}</option>
                </select>
              </div>
              <MarkdownEditor name="bodyMd" required placeholder={t("bodyMd")} rows={5} />
              <label className="brain-private-toggle">
                <input type="checkbox" name="isPrivate" defaultChecked />
                <span>{t("privateDraftOnlyMe")}</span>
              </label>
              <button type="submit">{t("create")}</button>
            </form>
          </section>
        </aside>
      </section>
    </div>
  );
}

function authorityLabel(authority: string, t: Awaited<ReturnType<typeof getTranslations>>) {
  if (authority === "AUTHORITATIVE") return t("authorityAuthoritative");
  if (authority === "HISTORICAL") return t("authorityHistorical");
  if (authority === "DRAFT") return t("authorityDraft");
  return t("authorityReference");
}

function authorityTagClass(authority: string) {
  if (authority === "DRAFT") return "tag warning";
  if (authority === "AUTHORITATIVE") return "tag";
  return "tag neutral";
}

async function listSearchResultArticleRefs(params: {
  workspaceId: string;
  actor: AppActor;
  membership: { id?: string | null; role?: string | null } | null | undefined;
  results: Array<{ sourceId: string; sourceType: string }>;
  visibleArticleRefs: Array<{ id: string; slug: string }>;
}) {
  const unresolvedRefs = getUnresolvedBrainSearchArticleRefs(params.results, params.visibleArticleRefs);
  if (unresolvedRefs.length === 0) return [];

  const candidates = await prisma.brainArticle.findMany({
    where: {
      AND: [
        { workspaceId: params.workspaceId, archivedAt: null },
        {
          OR: [
            { id: { in: unresolvedRefs } },
            { slug: { in: unresolvedRefs } },
          ],
        },
        { OR: brainArticleVisibility(params.actor, params.membership) },
      ],
    },
  });
  const readableIds = await readableArtifactIds(params.actor, params.workspaceId, "BrainArticle", candidates);
  return candidates.filter((article) => readableIds.has(article.id))
    .map(({ id, slug }) => ({ id, slug }));
}
