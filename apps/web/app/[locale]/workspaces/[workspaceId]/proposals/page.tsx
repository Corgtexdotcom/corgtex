import { ProposalRelationNotice } from "./ProposalRelationNotice";
import { ActionPagination as ProposalPagination } from "../actions/ActionPagination";
import { AdviceRequestWindowNotice } from "@/lib/components/AdviceRequestWindowNotice";
import { listAdviceRequestWindow, listCircles, listDeliberationEntriesForParents, listHumanMembers, listProposalDecisionStates, listProposals, requireWorkspaceMembership } from "@corgtex/domain";
import type { ProposalDecisionState } from "@corgtex/domain";
import type { ReactNode } from "react";
import { requirePageActor } from "@/lib/auth";
import { MarkdownExcerpt } from "@/lib/components/MarkdownRenderer";
import {
  WorkItemAttentionBadge,
  WorkItemCard,
  WorkItemFilterControls,
  WorkItemLifecycleBadge,
  WorkItemRelationshipTag,
  WorkItemToolbar,
} from "@/lib/components/WorkItemControls";
import { WorkItemKanbanBoard, type WorkItemKanbanColumn } from "@/lib/components/WorkItemKanbanBoard";
import { WorkItemEditForm } from "@/lib/components/WorkItemEditForm";
import { WorkItemResolutionDialog } from "@/lib/components/WorkItemResolutionDialog";
import { WorkItemTable, type WorkItemTableColumn, type WorkItemTableRow } from "@/lib/components/WorkItemTable";
import { formatWorkItemPriority, type WorkItemPriorityLabels } from "@/lib/work-item-priority";
import { reviewItemHref, reviewListQuery } from "@/lib/review-list-navigation";
import {
  buildWorkItemQuery,
  normalizeVisibleWorkItemColumns,
  normalizeWorkItemView,
  resolveWorkItemFilters,
  toggleWorkItemColumnVisibility,
} from "@/lib/work-item-view";
import { CreateProposalForm } from "./CreateProposalForm";
import { ProposalDraftFields } from "./ProposalDraftFields";
import { editProposalAction } from "./actions";
import {
  archiveProposalAction,
  resolveProposalAction,
  reopenProposalAction,
  submitProposalAction,
  returnProposalToDraftAction,
} from "../actions";
import { ItemActions } from "@/lib/components/ui/ItemActions";
import { getTranslations } from "next-intl/server";
import { prisma } from "@corgtex/shared";
import {
  PROPOSAL_COLUMN_STATUSES,
  PROPOSAL_STATUS_FILTERS,
  type ProposalColumnStatus,
  type ProposalStatusFilter,
  type ProposalStatusQuery,
  proposalWindow,
  resolveProposalStatusSearch,
} from "./view-model";

export const dynamic = "force-dynamic";

export default async function ProposalsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceId } = await params;
  const actor = await requirePageActor();
  const t = await getTranslations("proposals");
  const tCommon = await getTranslations("common");
  const tWork = await getTranslations("workItems");
  const tPaging = await getTranslations("actions");
  const resolvedSearch = searchParams ? await searchParams : {};
  const view = normalizeWorkItemView(resolvedSearch.view);
  const { statusFilters, statusQuery } = resolveProposalStatusSearch(
    resolvedSearch.status,
    view === "kanban" ? null : "OPEN",
  );
  const { circleIds, memberIds, sort } = resolveWorkItemFilters(resolvedSearch);
  const membership = await requireWorkspaceMembership({ actor, workspaceId });
  const options = { ...proposalWindow(view, statusFilters, resolvedSearch.page), circleIds, memberIds, sort };
  const [requested, currentWorkspace, circles, members, adviceWindow] = await Promise.all([
    listProposals(actor, workspaceId, options),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } }),
    listCircles(actor, workspaceId),
    listHumanMembers(workspaceId),
    listAdviceRequestWindow(actor, { workspaceId, subjectType: "PROPOSAL", status: "ACTIVE", take: 100, cursor: typeof resolvedSearch.adviceCursor === "string" ? resolvedSearch.adviceCursor : undefined }),
  ]);
  // When a saved page no longer exists, show the first page instead of claiming there is no work.
  const result = options.skip && !requested.items.length
    ? await listProposals(actor, workspaceId, { ...options, skip: 0 })
    : requested;
  const { items: proposals, statusCounts } = result;
  const page = 1 + result.skip / options.take;
  const pageCount = Math.max(1, Math.ceil(result.total / options.take));
  const pageQuery = (n: number) => reviewListQuery({ ...resolvedSearch, page: n > 1 ? String(n) : undefined }, "proposals");
  const pageHref = (n: number) => `?${pageQuery(n)}`;
  const activeAdviceRequests = adviceWindow.items;
  const decisionStates = await listProposalDecisionStates(actor, {
    workspaceId,
    proposalIds: proposals.map((proposal) => proposal.id),
  });
  const responses = await listDeliberationEntriesForParents(actor, {
    workspaceId,
    parentType: "PROPOSAL",
    parentIds: proposals.map((proposal) => proposal.id),
  });
  const contextQuery = pageQuery(page);
  const isDemo = currentWorkspace?.slug === "jnj-demo";
  const memberName = (member: { user: { displayName: string | null; email: string } }) => member.user.displayName || member.user.email;
  const memberOptions = members.map((member) => ({ id: member.id, label: memberName(member) }));
  const actorMemberId = actor.kind === "user"
    ? members.find((member) => member.user.id === actor.user.id)?.id
    : null;
  const defaultProposalOwnerMemberId = actorMemberId
    ?? (membership?.id && memberOptions.some((member) => member.id === membership.id)
      ? membership.id
      : "");
  const canManageProposal = (proposal: { authorUserId: string; ownerMemberId?: string | null }) => actor.kind === "agent"
    || membership?.role === "ADMIN"
    || (actor.kind === "user" && proposal.authorUserId === actor.user.id);
  const canResolveProposal = actor.kind === "agent" || Boolean(membership);
  const priorityLabels = {
    3: tWork("priorityUrgent"),
    2: tWork("priorityImportant"),
    1: tWork("priorityMedium"),
    0: tWork("priorityLow"),
  } satisfies WorkItemPriorityLabels;
  const priorityText = (priority: number | null | undefined) => formatWorkItemPriority(priority, priorityLabels);
  const ownerText = (proposal: { ownerMember?: { user: { displayName: string | null; email: string } } | null }) => proposal.ownerMember
    ? t("ownerMeta", { name: memberName(proposal.ownerMember) })
    : t("formOwnerNone");
  const activeProposals = proposals.filter((proposal) => !proposal.archivedAt);

  const groupedProposals = {
    DRAFT: activeProposals.filter((p) => p.status === "DRAFT"),
    OPEN: activeProposals.filter((p) => p.status === "OPEN" && !p.isPrivate),
    RESOLVED: activeProposals.filter((p) => p.status === "RESOLVED" && !p.isPrivate),
    ARCHIVED: proposals.filter((p) => Boolean(p.archivedAt)),
    ALL: proposals,
  };

  const count = (status: ProposalStatusFilter) => statusCounts?.[status] ?? groupedProposals[status].length;
  const activeAdviceRequestCounts = activeAdviceRequests.reduce((counts, request) => {
    const proposalId = request.process.subjectId;
    counts.set(proposalId, (counts.get(proposalId) ?? 0) + 1);
    return counts;
  }, new Map<string, number>());
  type ProposalListItem = (typeof proposals)[number];
  type ProposalMoveStatus = "DRAFT" | "OPEN" | "RESOLVED";
  const proposalMoveStatuses: ProposalMoveStatus[] = ["DRAFT", "OPEN", "RESOLVED"];
  const visibleProposalColumnIds = normalizeVisibleWorkItemColumns(resolvedSearch.columns, PROPOSAL_COLUMN_STATUSES);
  const allProposalColumnsVisible = visibleProposalColumnIds.length === PROPOSAL_COLUMN_STATUSES.length;
  const buildProposalColumnHref = (status: ProposalColumnStatus, queryStatus: ProposalStatusQuery = statusQuery) => buildWorkItemQuery({
    view: "kanban",
    status: queryStatus,
    circleIds,
    memberIds,
    columns: toggleWorkItemColumnVisibility(visibleProposalColumnIds, status, PROPOSAL_COLUMN_STATUSES),
  });
  const proposalColumnHideHrefs = Object.fromEntries(
    PROPOSAL_COLUMN_STATUSES.map((status) => [status, buildProposalColumnHref(status)]),
  );
  const proposalFilterHref = (status: ProposalStatusFilter) => view === "kanban"
    ? status === "ALL"
      ? buildWorkItemQuery({ view: "kanban", status: "ALL", circleIds, memberIds })
      : buildProposalColumnHref(status)
    : buildWorkItemQuery({ view, sort, circleIds, memberIds, status });
  const proposalFilterActive = (status: ProposalStatusFilter) => view === "kanban"
    ? status === "ALL"
      ? allProposalColumnsVisible
      : visibleProposalColumnIds.includes(status)
    : status === "ALL"
      ? statusFilters.length === 0
      : statusFilters.includes(status);

  function proposalStatusLabel(status: ProposalStatusFilter) {
    if (status === "DRAFT") return t("statusDraft");
    if (status === "OPEN") return t("statusOpen");
    if (status === "RESOLVED") return t("statusResolved");
    if (status === "ALL") return tWork("statusAll");
    return t("statusArchived");
  }

  function proposalMoveLabel(status: ProposalMoveStatus) {
    if (status === "DRAFT") return t("btnReturnToDraft");
    if (status === "OPEN") return t("btnOpen");
    return t("btnResolve");
  }

  function proposalLifecycleStatus(proposal: ProposalListItem) {
    if (proposal.archivedAt) return "ARCHIVED";
    if (proposal.status === "RESOLVED" && proposal.resolutionOutcome === "ADOPTED") return "ADOPTED";
    return proposal.status;
  }

  function proposalLifecycleLabel(proposal: ProposalListItem) {
    if (proposal.archivedAt) {
      return proposalStatusLabel("ARCHIVED");
    }
    if (proposal.status === "RESOLVED" && proposal.resolutionOutcome) {
      return `${proposalStatusLabel("RESOLVED")} · ${proposal.resolutionOutcome.replace("_", " ")}`;
    }
    return proposalStatusLabel(proposal.status as ProposalStatusFilter);
  }

  function proposalDecisionTags(state: ProposalDecisionState | null) {
    if (!state) return [];
    const tags: ReactNode[] = [];
    if (state.needsReview) {
      tags.push(<WorkItemAttentionBadge key="review-requested">{t("decisionTagReviewRequested")}</WorkItemAttentionBadge>);
    } else if (state.currentMemberDecision || state.currentUserOpenObjectionId) {
      tags.push(<WorkItemAttentionBadge key="reviewed" tone="success">{t("decisionTagReviewed")}</WorkItemAttentionBadge>);
    } else {
      tags.push(<WorkItemAttentionBadge key="decision-open" tone="info">{t("decisionTagOpen")}</WorkItemAttentionBadge>);
    }
    if (state.openObjections.length > 0) {
      tags.push(<WorkItemAttentionBadge key="objection-open" tone="danger">{t("decisionTagObjectionOpen", { count: state.openObjections.length })}</WorkItemAttentionBadge>);
    }
    return tags;
  }

  function renderProposalMove(proposal: ProposalListItem, targetStatus: ProposalMoveStatus, options: { hidden?: boolean; primary?: boolean } = {}) {
    const key = `${options.hidden ? "hidden-" : ""}move-${targetStatus.toLowerCase()}`;
    const transition = `${proposal.id}:${targetStatus}`;
    const buttonClass = options.primary ? "primary small" : undefined;
    const buttonProps = options.hidden ? { "aria-hidden": true, tabIndex: -1 } : {};

    if (targetStatus === "RESOLVED") {
      return (
        <span
          key={key}
          data-work-item-dialog={transition}
          className={options.hidden ? "nr-hidden-transition-trigger" : undefined}
        >
          <WorkItemResolutionDialog
            action={resolveProposalAction}
            buttonLabel={t("btnResolve")}
            title={tWork("resolveProposalTitle")}
            noteName="decisionMd"
            noteLabel={tWork("resolutionNote")}
            notePlaceholder={t("placeholderDecisionMd")}
            hiddenFields={{ workspaceId, proposalId: proposal.id, expectedProposalUpdatedAt: proposal.updatedAt.toISOString() }}
            outcomeName="outcome"
            outcomeLabel={t("formResolutionOutcome")}
            outcomeOptions={[
              { value: "ADOPTED", label: t("outcomeAdopted") },
              { value: "NOT_ADOPTED", label: t("outcomeNotAdopted") },
              { value: "WITHDRAWN", label: t("outcomeWithdrawn") },
            ]}
            submitLabel={t("btnResolve")}
            cancelLabel={tCommon("cancel")}
            fileLabel={tWork("evidence")}
            className={options.primary ? "primary small" : undefined}
          />
        </span>
      );
    }

    if (targetStatus === "DRAFT") {
      return (
        <form
          key={key}
          action={returnProposalToDraftAction}
          data-work-item-transition={transition}
          className={options.hidden ? "nr-hidden-transition-form" : undefined}
        >
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="proposalId" value={proposal.id} />
          <input type="hidden" name="expectedProposalUpdatedAt" value={proposal.updatedAt.toISOString()} />
          <button type="submit" className={buttonClass} {...buttonProps}>{proposalMoveLabel(targetStatus)}</button>
        </form>
      );
    }

    const actionHandler = proposal.status === "DRAFT" ? submitProposalAction : reopenProposalAction;
    return (
      <form
        key={key}
        action={actionHandler}
        data-work-item-transition={transition}
        className={options.hidden ? "nr-hidden-transition-form" : undefined}
      >
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="proposalId" value={proposal.id} />
        <input type="hidden" name="expectedProposalUpdatedAt" value={proposal.updatedAt.toISOString()} />
        <button type="submit" className={buttonClass} {...buttonProps}>{proposalMoveLabel(targetStatus)}</button>
      </form>
    );
  }

  function proposalControls(proposal: ProposalListItem) {
    if (proposal.archivedAt) return { hiddenTransitions: [], moreItems: [], primaryAction: null };
    const canManage = canManageProposal(proposal);
    const review = decisionStates.get(proposal.id);
    const reviewStarted = Boolean(review?.openObjections.length || review?.reviewers.some(reviewer => reviewer.choice));
    const canEditContent = canManage && (proposal.status === "DRAFT" || (proposal.status === "OPEN" && !reviewStarted));
    const moreItems: ReactNode[] = [];
    const primaryMoveTarget: ProposalMoveStatus | null = canManage && proposal.status === "DRAFT"
      ? "OPEN"
      : canResolveProposal && proposal.status === "OPEN"
        ? "RESOLVED"
        : null;
    const canMoveToStatus = (targetStatus: ProposalMoveStatus) => {
      if (proposal.archivedAt || targetStatus === proposal.status) return false;
      if (proposal.status === "DRAFT" || targetStatus === "DRAFT") return canManage;
      if (targetStatus === "RESOLVED" || targetStatus === "OPEN") return canResolveProposal;
      return true;
    };
    const hiddenTransitions = proposalMoveStatuses
      .filter((targetStatus) => canMoveToStatus(targetStatus) && targetStatus !== primaryMoveTarget)
      .map((targetStatus) => renderProposalMove(proposal, targetStatus, { hidden: true }));
    for (const targetStatus of proposalMoveStatuses) {
      if (!canMoveToStatus(targetStatus) || targetStatus === primaryMoveTarget) continue;
      moreItems.push(renderProposalMove(proposal, targetStatus));
    }
    if (canEditContent) {
      moreItems.push(
        <details key="edit">
          <summary className="nr-hide-marker nr-action-summary">
            {t("btnEdit")}
          </summary>
          <WorkItemEditForm
            action={editProposalAction}
            expectedVersion={proposal.version}
            currentHref={`/workspaces/${workspaceId}/proposals/${proposal.id}`}
            submitLabel={proposal.status === "DRAFT" ? t("btnSaveDraft") : tCommon("save")}
            className="action-menu-form"
          >
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <input type="hidden" name="proposalId" value={proposal.id} />
            <ProposalDraftFields
              defaultTitle={proposal.title}
              defaultBodyMd={proposal.bodyMd}
              defaultPriority={proposal.priority}
              defaultOwnerMemberId={proposal.ownerMemberId}
              members={memberOptions}
            />
          </WorkItemEditForm>
        </details>,
      );
    }
    if (canManage && !proposal.archivedAt && (proposal.status === "DRAFT" || proposal.status === "RESOLVED")) {
      moreItems.push(<div key="divider" className="action-menu-divider" />);
      moreItems.push(
        <form key="archive" action={archiveProposalAction}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="proposalId" value={proposal.id} />
          <button type="submit" className="danger">{t("btnArchive")}</button>
        </form>,
      );
    }

    const primaryAction = primaryMoveTarget ? renderProposalMove(proposal, primaryMoveTarget, { primary: true }) : null;

    return { hiddenTransitions, moreItems, primaryAction };
  }

  function renderProposalCard(proposal: ProposalListItem, compact = false) {
    const detailHref = reviewItemHref(`/workspaces/${workspaceId}/proposals/${proposal.id}`, contextQuery);
    const { hiddenTransitions, moreItems, primaryAction } = proposalControls(proposal);
    const adviceRequestCount = activeAdviceRequestCounts.get(proposal.id) ?? 0;
    const decisionTags = proposalDecisionTags(decisionStates.get(proposal.id) ?? null);
    const cardBadges: ReactNode[] = [];
    if (!compact) {
      cardBadges.push(
        <WorkItemLifecycleBadge key="lifecycle" status={proposalLifecycleStatus(proposal)} label={proposalLifecycleLabel(proposal)} />,
      );
    }
    if (adviceRequestCount > 0) {
      cardBadges.push(
        <WorkItemAttentionBadge key="advice-request">{t("adviceRequestedCount", { count: adviceRequestCount })}{(!adviceWindow.complete || Boolean(resolvedSearch.adviceCursor)) && ` (${tWork("adviceCountWindow")})`}</WorkItemAttentionBadge>,
      );
    }
    cardBadges.push(...decisionTags);

    return (
      <WorkItemCard
        key={proposal.id}
        compact={compact}
        href={detailHref}
        title={proposal.title}
        titlePrefix={!compact && proposal.status === "DRAFT" ? <span title={t("privateDraftTooltip")} style={{ marginRight: 6 }}>◆</span> : null}
        ariaLabel={tWork("openItem", { title: proposal.title })}
        badges={cardBadges.length > 0 ? cardBadges : null}
        body={(
          <>
            <MarkdownExcerpt markdown={proposal.summary ?? proposal.bodyMd} maxLength={compact ? 120 : 180} as="div" className="nr-excerpt" />
            {responses.get(proposal.id)?.at(-1)?.bodyMd && (
              <p className="nr-item-meta">{t("responsePreview", {
                name: responses.get(proposal.id)!.at(-1)!.author?.displayName || responses.get(proposal.id)!.at(-1)!.author?.email || t("authorUnknown"),
                count: responses.get(proposal.id)!.length,
              })} <MarkdownExcerpt markdown={responses.get(proposal.id)!.at(-1)!.bodyMd} maxLength={100} as="span" /></p>
            )}
            <div className="nr-item-meta mt-2">
              {ownerText(proposal)} · {new Date(proposal.createdAt).toLocaleDateString()} · {priorityText(proposal.priority)}
              {proposal.circle ? ` · ${proposal.circle.name}` : ""}
              {" · "}
              {proposal.version > 1 ? (
                <a href={`/workspaces/${workspaceId}/versions?entityType=PROPOSAL&entityId=${encodeURIComponent(proposal.id)}`} draggable={false}>v{proposal.version}</a>
              ) : (
                <>v{proposal.version}</>
              )}
            </div>
            {(proposal.tensions?.length > 0 || proposal.actions?.length > 0 || proposal.relationWindow?.complete === false) && (
              <div className="nr-tag-group">
                <ProposalRelationNotice window={proposal.relationWindow} label={t("relationWindowLimited")} />
                {proposal.tensions?.map((linkedTension) => (
                  <WorkItemRelationshipTag key={linkedTension.id} href={`/workspaces/${workspaceId}/tensions/${linkedTension.id}`}>
                    {t("tensionTag", { title: linkedTension.title })}
                  </WorkItemRelationshipTag>
                ))}
                {proposal.actions?.map((action) => (
                  <WorkItemRelationshipTag key={action.id} href={`/workspaces/${workspaceId}/actions/${action.id}`}>
                    {t("actionTag", { title: action.title })}
                  </WorkItemRelationshipTag>
                ))}
              </div>
            )}
          </>
        )}
        actions={!isDemo ? (
          <ItemActions
            moreLabel={tCommon("moreActions")}
            moreRole="dialog"
            primary={primaryAction}
            more={moreItems.length > 0 ? moreItems : null}
          />
        ) : null}
        hiddenTransitions={!isDemo && hiddenTransitions.length > 0 ? (
          <div className="nr-transition-controls">
            {hiddenTransitions}
          </div>
        ) : null}
      />
    );
  }

  function renderEmptyProposalState() {
    return (
      <div className="nr-item nr-empty-state">
        <h3 className="nr-empty-title">{t("whatIsProposalTitle")}</h3>
        <p className="muted nr-empty-desc">
          {t("whatIsProposalDesc")}
        </p>
      </div>
    );
  }

  const proposalTableColumns: WorkItemTableColumn[] = [
    { id: "item", label: tWork("tableItem"), cellClassName: "nr-work-item-table-main" },
    { id: "status", label: tWork("tableStatus") },
    { id: "owner", label: tWork("tableOwner") },
    { id: "created", label: tWork("tableCreated") },
    { id: "priority", label: t("formPriority"), align: "right" },
    { id: "links", label: tWork("tableLinks") },
    { id: "actions", label: tWork("tableActions"), cellClassName: "nr-work-item-table-actions" },
  ];

  function proposalTableRow(proposal: ProposalListItem): WorkItemTableRow {
    const detailHref = reviewItemHref(`/workspaces/${workspaceId}/proposals/${proposal.id}`, contextQuery);
    const { hiddenTransitions, moreItems, primaryAction } = proposalControls(proposal);
    const adviceRequestCount = activeAdviceRequestCounts.get(proposal.id) ?? 0;
    const decisionTags = proposalDecisionTags(decisionStates.get(proposal.id) ?? null);
    const statusText = proposalLifecycleLabel(proposal);

    return {
      id: proposal.id,
      cells: {
        item: (
          <>
            <a href={detailHref} className="nr-work-item-table-title">
              {proposal.status === "DRAFT" && <span title={t("privateDraftTooltip")} style={{ marginRight: 6 }}>◆</span>}
              {proposal.title}
            </a>
            <MarkdownExcerpt markdown={proposal.summary ?? proposal.bodyMd} maxLength={140} as="div" className="nr-work-item-table-meta" />
            {responses.get(proposal.id)?.at(-1)?.bodyMd && <div className="nr-work-item-table-meta">{t("responsePreview", {
              name: responses.get(proposal.id)!.at(-1)!.author?.displayName || responses.get(proposal.id)!.at(-1)!.author?.email || t("authorUnknown"),
              count: responses.get(proposal.id)!.length,
            })} <MarkdownExcerpt markdown={responses.get(proposal.id)!.at(-1)!.bodyMd} maxLength={100} as="span" /></div>}
          </>
        ),
        status: <WorkItemLifecycleBadge status={proposalLifecycleStatus(proposal)} label={statusText} />,
        owner: (
          <div className="nr-work-item-table-meta">
            <div>{ownerText(proposal)}</div>
            <div>{t("authorMeta", { name: proposal.author.displayName || proposal.author.email })}</div>
            {proposal.circle && <div>{proposal.circle.name}</div>}
          </div>
        ),
        created: <span className="nr-work-item-table-meta">{new Date(proposal.createdAt).toLocaleDateString()}</span>,
        priority: priorityText(proposal.priority),
        links: (
          <div className="nr-work-item-table-meta nr-work-item-table-tags">
            {proposal.version > 1 ? (
              <a href={`/workspaces/${workspaceId}/versions?entityType=PROPOSAL&entityId=${encodeURIComponent(proposal.id)}`}>v{proposal.version}</a>
            ) : (
              <span>v{proposal.version}</span>
            )}
            <ProposalRelationNotice window={proposal.relationWindow} label={t("relationWindowLimited")} />
                {proposal.tensions?.map((linkedTension) => (
              <WorkItemRelationshipTag key={linkedTension.id} href={`/workspaces/${workspaceId}/tensions/${linkedTension.id}`}>
                {t("tensionTag", { title: linkedTension.title })}
              </WorkItemRelationshipTag>
            ))}
            {proposal.actions?.map((action) => (
              <WorkItemRelationshipTag key={action.id} href={`/workspaces/${workspaceId}/actions/${action.id}`}>
                {t("actionTag", { title: action.title })}
              </WorkItemRelationshipTag>
            ))}
            {adviceRequestCount > 0 && (
              <WorkItemAttentionBadge>{t("adviceRequestedCount", { count: adviceRequestCount })}{(!adviceWindow.complete || Boolean(resolvedSearch.adviceCursor)) && ` (${tWork("adviceCountWindow")})`}</WorkItemAttentionBadge>
            )}
            {decisionTags}
          </div>
        ),
        actions: !isDemo ? (
          <>
            <ItemActions
              moreLabel={tCommon("moreActions")}
              moreRole="dialog"
              primary={primaryAction}
              more={moreItems.length > 0 ? moreItems : null}
            />
            {hiddenTransitions.length > 0 && (
              <div className="nr-transition-controls">
                {hiddenTransitions}
              </div>
            )}
          </>
        ) : null,
      },
    };
  }

  function proposalAddCard() {
    if (isDemo) return null;
    return (
      <details className="nr-kanban-add-card">
        <summary className="nr-hide-marker nr-kanban-add-trigger">
          {tWork("newDraftCard")}
        </summary>
        <CreateProposalForm
          workspaceId={workspaceId}
          members={memberOptions}
          defaultOwnerMemberId={defaultProposalOwnerMemberId}
          compact
        />
      </details>
    );
  }

  const proposalColumns: WorkItemKanbanColumn[] = PROPOSAL_COLUMN_STATUSES.map((status) => ({
    id: status,
    label: proposalStatusLabel(status),
    count: count(status),
    empty: <p className="muted">{t("whatIsProposalDesc")}</p>,
    addCard: (
      <>
        {count(status) > groupedProposals[status].length && (
          <a className="link-button small" href={buildWorkItemQuery({ view: "list", sort, circleIds, memberIds, status })}>
            {tWork("listView")} · {proposalStatusLabel(status)} ({groupedProposals[status].length}/{count(status)})
          </a>
        )}
        {status === "DRAFT" && proposalAddCard()}
      </>
    ),
    items: groupedProposals[status].map((proposal) => ({
      id: proposal.id,
      status,
      sort: {
        priority: proposal.priority,
        date: proposal.createdAt,
        alpha: proposal.title,
      },
      node: renderProposalCard(proposal, true),
    })),
  }));

  return (
    <>
      <div id="advice-requests" />
      <AdviceRequestWindowNotice page={adviceWindow} path={`/workspaces/${workspaceId}/proposals`} search={resolvedSearch}
        labels={{ limited: tWork("adviceWindowLimited"), older: tWork("olderAdviceRequests"), newest: tWork("newestAdviceRequests") }} />
      <header className="nr-masthead nr-masthead-left">
        <h1 className="nr-masthead-title">{t("pageTitle")}</h1>
        <div className="nr-masthead-meta">
          <span>{t("pageDescription")}</span>
        </div>
      </header>

      <section className="ws-section">
        <div className="nr-work-board-header">
          <div className="nr-filter-bar">
            {PROPOSAL_STATUS_FILTERS.map((status) => (
              <a
                key={status}
                href={proposalFilterHref(status)}
                className={`nr-filter-item ${proposalFilterActive(status) ? "nr-filter-active" : ""}`}
              >
                {proposalStatusLabel(status)} ({count(status)})
              </a>
            ))}
          </div>
          <WorkItemToolbar
            currentView={view}
            currentSort={sort}
            listHref={buildWorkItemQuery({ sort, circleIds, memberIds, status: statusQuery, view: "list" })}
            kanbanHref={buildWorkItemQuery({ circleIds, memberIds, view: "kanban" })}
            tableHref={buildWorkItemQuery({ sort, circleIds, memberIds, status: statusQuery, view: "table" })}
            sortLinks={{
              priority: buildWorkItemQuery({ view: view === "table" ? "table" : "list", circleIds, memberIds, status: statusQuery, sort: "priority" }),
              date: buildWorkItemQuery({ view: view === "table" ? "table" : "list", circleIds, memberIds, status: statusQuery, sort: "date" }),
              alpha: buildWorkItemQuery({ view: view === "table" ? "table" : "list", circleIds, memberIds, status: statusQuery, sort: "alpha" }),
            }}
            listLabel={tWork("listView")}
            kanbanLabel={tWork("kanbanView")}
            tableLabel={tWork("tableView")}
            sortLabel={tWork("sort")}
            sortPriorityLabel={tWork("sortPriority")}
            sortDateLabel={tWork("sortDate")}
            sortAlphaLabel={tWork("sortAlpha")}
            label={tWork("viewMode")}
          />
        </div>
        <WorkItemFilterControls
          action={`/workspaces/${workspaceId}/proposals`}
          view={view}
          sort={view !== "kanban" ? sort : undefined}
          columns={view === "kanban" && !allProposalColumnsVisible ? visibleProposalColumnIds : undefined}
          status={statusQuery === "ALL" ? "ALL" : undefined}
          statusOptions={PROPOSAL_STATUS_FILTERS.map((filter) => ({ id: filter, label: proposalStatusLabel(filter) }))}
          statusValues={statusFilters}
          showStatusFilter={false}
          summaryLabel={tWork("advancedFilters")}
          circleIds={circleIds}
          memberIds={memberIds}
          circles={circles.map((circle) => ({ id: circle.id, label: circle.name }))}
          members={memberOptions}
          labels={{
            status: tWork("status"),
            allStatuses: tWork("allStatuses"),
            circle: tWork("circle"),
            person: tWork("person"),
            allCircles: tWork("allCircles"),
            allPeople: tWork("allPeople"),
            selectAll: tWork("selectAll"),
            unselectAll: tWork("unselectAll"),
            selectedCount: tWork("selectedCount", { count: "{count}" }),
            apply: tWork("applyFilters"),
            clear: tWork("clearFilters"),
          }}
        />

        {view === "kanban" ? (
          <WorkItemKanbanBoard
            columns={proposalColumns}
            storageKey={`work-items:${workspaceId}:proposals`}
            visibleColumnIds={visibleProposalColumnIds}
            hideColumnHrefs={proposalColumnHideHrefs}
            settingsLabel={tWork("columnSettings")}
            resetLabel={tWork("resetColumns")}
            hideLabel={tWork("hideColumn")}
            moveUpLabel={tWork("moveColumnLeft")}
            moveDownLabel={tWork("moveColumnRight")}
            hideShortLabel={tWork("hideColumnShort")}
            moveUpShortLabel={tWork("moveColumnLeftShort")}
            moveDownShortLabel={tWork("moveColumnRightShort")}
            sortLabel={tWork("sort")}
            sortPriorityLabel={tWork("sortPriority")}
            sortDateLabel={tWork("sortDate")}
            sortAlphaLabel={tWork("sortAlpha")}
            dragUnavailableLabel={tWork("dragUnavailable")}
          />
        ) : view === "table" ? (
          <WorkItemTable
            columns={proposalTableColumns}
            rows={proposals.map((proposal) => proposalTableRow(proposal))}
            empty={renderEmptyProposalState()}
          />
        ) : (
          <div>
            {proposals.length === 0 && (
              renderEmptyProposalState()
            )}
            {proposals.map((proposal) => renderProposalCard(proposal))}
          </div>
        )}
        {view !== "kanban" && pageCount > 1 && (
          <ProposalPagination
            page={page}
            pageCount={pageCount}
            summary={tPaging("paginationSummary", { page, pageCount, count: proposals.length, total: result.total })}
            previousHref={pageHref(page - 1)}
            nextHref={pageHref(page + 1)}
            labels={{ pagination: t("pageTitle"), previous: tPaging("paginationPrevious"), next: tPaging("paginationNext") }}
          />
        )}
      </section>
    </>
  );
}
