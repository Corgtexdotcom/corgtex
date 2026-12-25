import { adviceRequestUrl } from "@/lib/workspace-entity-url";
import { AdviceRequestWindowNotice, adviceRequestSelection } from "@/lib/components/AdviceRequestWindowNotice";
import { notFound } from "next/navigation";
import Link from "next/link";
import { AppError, getProposal, ArchiveMetadataReadRelease, getWorkspaceArchiveRecord, listAdviceRequestWindow, listDeliberationEntries, listExternalResourceAttachments, listHumanMembers, listProposalDecisionStates, listProposals, listWorkItemEvidence, listWorkItemVersions, requireWorkspaceMembership } from "@corgtex/domain";
import type { ProposalDecisionState } from "@corgtex/domain";
import type { ApprovalDecisionChoice } from "@prisma/client";
import { requirePageActor } from "@/lib/auth";
import { MarkdownRenderer } from "@/lib/components/MarkdownRenderer";
import { WorkItemResolutionDialog } from "@/lib/components/WorkItemResolutionDialog";
import { ArchivedItemBanner } from "@/lib/components/ArchivedItemBanner";
import { UnavailableItemStatus } from "@/lib/components/UnavailableItemStatus";
import { ExternalResourceAttachForm, ExternalResourceCards } from "@/lib/components/ExternalResourceCards";
import { DeliberationThread } from "@/lib/components/DeliberationThread";
import { DeliberationComposer } from "@/lib/components/DeliberationComposer";
import { AdviceRequestForm } from "@/lib/components/AdviceRequestForm";
import { WorkItemConversationSurface, WorkItemRequestList } from "@/lib/components/WorkItemConversation";
import { WorkItemEditForm } from "@/lib/components/WorkItemEditForm";
import { WorkItemAttentionBadge, WorkItemBadge, WorkItemLifecycleBadge, WorkItemRelationshipTag } from "@/lib/components/WorkItemControls";
import { getDeliberationTargets } from "@/lib/deliberation-targets";
import { canActorReplyToAdviceRequest } from "@/lib/advice-request-audience";
import { canOpenPrivateDraft } from "@/lib/governance-open-guards";
import { createProposalObjectionAction, decideProposalApprovalAction, editProposalAction, requestProposalAdviceAction, resolveProposalAction, resolveProposalObjectionAction, returnProposalToDraftAction, submitProposalAction } from "../actions";
import { ProposalDraftFields } from "../ProposalDraftFields";
import { resolveProposalDeliberationComposer } from "../proposal-deliberation";
import { getFormatter, getTranslations } from "next-intl/server";
import { formatWorkItemPriority, type WorkItemPriorityLabels } from "@/lib/work-item-priority";
import { normalizeWorkItemView, resolveWorkItemFilters } from "@/lib/work-item-view";
import { parseReviewListQuery, reviewItemHref, reviewListHref, reviewNeighbors } from "@/lib/review-list-navigation";
import { proposalWindow, resolveProposalStatusSearch } from "../view-model";
import { ReviewerRoster } from "@/lib/components/ReviewerRoster";
import { ProposalDecisionButton } from "@/lib/components/ProposalDecisionButton";

export const dynamic = "force-dynamic";

async function archivedSafeRead<T>(isArchived: boolean, read: Promise<T>, fallback: T): Promise<T> {
  if (!isArchived) return read;
  try {
    return await read;
  } catch {
    return fallback;
  }
}

export default async function ProposalDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; proposalId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceId, proposalId } = await params;
  const resolvedSearch = searchParams ? await searchParams : {};
  const retry = resolvedSearch.reviewChanged === "1" || resolvedSearch.reviewUnavailable === "1";
  const actor = await requirePageActor();
  const archiveRelease = new ArchiveMetadataReadRelease(actor, workspaceId);
  const t = await getTranslations("proposals");
  const tCommon = await getTranslations("common");
  const tWork = await getTranslations("workItems");
  const format = await getFormatter();

  const membership = await requireWorkspaceMembership({ actor, workspaceId });
  let proposal: Awaited<ReturnType<typeof getProposal>>;
  try {
    proposal = await getProposal(actor, { workspaceId, proposalId, includeArchived: true });
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") {
      const archiveRecord = await getWorkspaceArchiveRecord(actor, {
        workspaceId,
        entityType: "Proposal",
        entityId: proposalId,
        includePurged: true,
      });
      const canShowArchiveRecord = actor.kind === "agent" || membership?.role === "ADMIN";
      return (
        <UnavailableItemStatus
          workspaceId={workspaceId}
          entityType="Proposal"
          entityId={proposalId}
          archiveRecord={canShowArchiveRecord ? archiveRecord : null}
          backHref={`/workspaces/${workspaceId}/proposals`}
          backLabel={t("backToProposals")}
        />
      );
    }
    throw error;
  }
  if (!proposal) notFound();
  const isArchived = Boolean(proposal.archivedAt);
  const reviewParam = (await searchParams)?.review;
  const hasReviewContext = reviewParam !== undefined;
  const { search: listSearch, query: listQuery } = parseReviewListQuery(reviewParam, "proposals");
  const listView = normalizeWorkItemView(listSearch.view);
  const { statusFilters } = resolveProposalStatusSearch(listSearch.status, listView === "kanban" ? null : "OPEN");
  const { circleIds, memberIds, sort } = resolveWorkItemFilters(listSearch);
  const { items: contextItems } = hasReviewContext && listView !== "kanban"
    ? await listProposals(actor, workspaceId, { ...proposalWindow(listView, statusFilters, listSearch.page), circleIds, memberIds, sort })
    : { items: [] };
  const contextIds = contextItems.map((item) => item.id);
  const { previousId, nextId } = reviewNeighbors(contextIds, proposalId);
  const listHref = reviewListHref(`/workspaces/${workspaceId}/proposals`, listQuery);

  const [deliberationEntries, versionHistory, evidence, externalResourceAttachments, adviceWindow, archiveRecord, members, decisionStates] = await Promise.all([
    archivedSafeRead(isArchived, listDeliberationEntries(actor, {
      workspaceId,
      parentType: "PROPOSAL",
      parentId: proposalId,
    }), []),
    archivedSafeRead(isArchived, listWorkItemVersions(actor, { workspaceId, entityType: "PROPOSAL", entityId: proposalId }), {
      entityType: "Proposal" as const,
      entityId: proposalId,
      currentVersion: proposal.version,
      versions: [],
    }),
    archivedSafeRead(isArchived, listWorkItemEvidence(actor, { workspaceId, entityType: "Proposal", entityId: proposalId }), []),
    archivedSafeRead(isArchived, listExternalResourceAttachments(actor, { workspaceId, entityType: "Proposal", entityId: proposalId }), []),
    isArchived ? Promise.resolve({ items: [], complete: true, nextCursor: null }) : listAdviceRequestWindow(actor, { workspaceId, subjectType: "PROPOSAL", subjectId: proposalId, ...adviceRequestSelection(resolvedSearch) }),
    isArchived
      ? archivedSafeRead(true, getWorkspaceArchiveRecord(actor, { workspaceId, entityType: "Proposal", entityId: proposal.id }, archiveRelease), null)
      : Promise.resolve(null),
    isArchived ? Promise.resolve([]) : listHumanMembers(workspaceId),
    isArchived ? Promise.resolve(new Map<string, ProposalDecisionState>()) : listProposalDecisionStates(actor, { workspaceId, proposalIds: [proposalId] }),
  ]);
  const adviceRequests = adviceWindow.items;
  const decisionState = decisionStates.get(proposal.id) ?? null;
  const deliberationTargets = isArchived
    ? { options: [], defaultValue: "", actorMemberId: null, actorCircleIds: [] }
    : await getDeliberationTargets({ actor, workspaceId, parentCircleId: proposal.circleId });
  const targetOptions = deliberationTargets.options.map((option) => ({
    ...option,
    label: option.kind === "circle"
      ? t("targetCircle", { name: option.name })
      : t("targetPerson", { name: option.name }),
  }));
  const mappedEntries = deliberationEntries.map((e) => ({
    ...e,
    authorName: e.author?.displayName || e.author?.email || t("authorUnknown"),
    authorInitials: (e.author?.displayName || e.author?.email || "U").substring(0, 2).toUpperCase(),
    targetLabel: e.targetCircle
      ? t("targetCircle", { name: e.targetCircle.name })
      : e.targetMember
        ? t("targetPerson", { name: e.targetMember.user.displayName || e.targetMember.user.email })
        : null,
  }));

  const ageText = (date: Date) => {
    const days = Math.floor((Date.now() - new Date(date).getTime()) / (1000 * 60 * 60 * 24));
    if (days === 0) return t("ageToday");
    if (days === 1) return t("ageYesterday");
    return t("ageDaysAgo", { count: days });
  };

  const proposalLifecycleStatus = proposal.archivedAt
    ? "ARCHIVED"
    : proposal.status === "RESOLVED" && proposal.resolutionOutcome === "ADOPTED"
      ? "ADOPTED"
      : proposal.status;
  const proposalLifecycleLabel = proposal.archivedAt
    ? t("statusArchived")
    : proposal.status === "RESOLVED" && proposal.resolutionOutcome
      ? `${t("statusResolved")} · ${proposal.resolutionOutcome.replace("_", " ")}`
      : {
        DRAFT: t("statusDraft"),
        OPEN: t("statusOpen"),
        RESOLVED: t("statusResolved"),
      }[proposal.status];

  const authorName = proposal.author?.displayName || proposal.author?.email || t("authorUnknown");
  const memberName = (member: { user: { displayName: string | null; email: string } }) => member.user.displayName || member.user.email;
  const memberOptions = members.map((member) => ({ id: member.id, label: memberName(member) }));
  const ownerName = proposal.ownerMember ? memberName(proposal.ownerMember) : null;
  const ownerText = ownerName ? t("ownerMeta", { name: ownerName }) : t("formOwnerNone");
  const priorityLabels = {
    3: tWork("priorityUrgent"),
    2: tWork("priorityImportant"),
    1: tWork("priorityMedium"),
    0: tWork("priorityLow"),
  } satisfies WorkItemPriorityLabels;
  const priorityText = formatWorkItemPriority(proposal.priority, priorityLabels);
  const isAuthor = proposal.authorUserId === (actor.kind === "user" ? actor.user.id : "");
  const isOwner = Boolean(membership?.id) && proposal.ownerMemberId === membership?.id;
  const isAdmin = actor.kind === "agent" || membership?.role === "ADMIN";
  const actorUserId = actor.kind === "user" ? actor.user.id : null;
  const actorMemberId = deliberationTargets.actorMemberId;
  const actorCircleIds = new Set(deliberationTargets.actorCircleIds);
  const canManage = !isArchived && (actor.kind === "agent" || membership?.role === "ADMIN" || isAuthor);
  const reviewStarted = Boolean(decisionState?.openObjections.length || decisionState?.reviewers.some(reviewer => reviewer.choice));
  const canEditContent = canManage && (proposal.status === "DRAFT" || (proposal.status === "OPEN" && !reviewStarted));
  const canResolve = !isArchived && (actor.kind === "agent" || Boolean(membership));
  const assignments = proposal.actions.filter(action => action.outstanding);
  const otherActions = proposal.actions.filter(action => !action.outstanding);
  const canRequestAdvice = !isArchived && actor.kind === "user" && proposal.status === "OPEN" && !proposal.isPrivate && (isAuthor || isOwner || membership?.role === "ADMIN");
  const canManageEntry = (entry: (typeof deliberationEntries)[number]) => !isArchived && Boolean(
    isAdmin
      || (actorUserId && entry.authorUserId === actorUserId)
      || isAuthor
      || (actorMemberId && entry.targetMemberId === actorMemberId)
      || (entry.targetCircleId && actorCircleIds.has(entry.targetCircleId)),
  );
  const canReplyToAdviceRequest = (request: (typeof adviceRequests)[number]) => {
    return canActorReplyToAdviceRequest(request, {
      userId: actorUserId,
      memberId: actorMemberId,
      circleIds: actorCircleIds,
    });
  };
  const memberRequestOptions = targetOptions
    .filter((option) => option.kind === "member")
    .map((option) => ({ value: option.value.slice("member:".length), label: option.name }));
  const circleRequestOptions = targetOptions
    .filter((option) => option.kind === "circle")
    .map((option) => ({ value: option.value.slice("circle:".length), label: option.name }));
  const defaultCircleValue = proposal.circleId && circleRequestOptions.some((option) => option.value === proposal.circleId)
    ? proposal.circleId
    : circleRequestOptions[0]?.value ?? "";
  const dateTimeLabel = (value: Date | string | null | undefined) => value
    ? format.dateTime(new Date(value), { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })
    : null;
  const decisionModeLabel = (mode: string) => {
    const labels: Record<string, string> = {
      SINGLE: t("decisionModeSingle"),
      MAJORITY: t("decisionModeMajority"),
      CONSENSUS: t("decisionModeConsensus"),
      CONSENT: t("decisionModeConsent"),
    };
    return labels[mode] ?? mode;
  };
  const decisionChoiceLabel = (choice: string) => {
    const labels: Record<string, string> = {
      APPROVE: t("decisionApprove"),
      REJECT: t("decisionReject"),
      ABSTAIN: t("decisionAbstain"),
      AGREE: t("decisionAgree"),
      BLOCK: t("decisionBlock"),
    };
    return labels[choice] ?? choice;
  };
  const decisionSummaryLabel = (state: ProposalDecisionState) => {
    if (state.mode === "CONSENT") {
      return t("decisionConsentSummary", {
        reviewed: state.outcome.summary.agree + state.outcome.summary.abstain,
        objections: state.openObjections.length,
      });
    }

    return t("decisionVoteSummary", {
      approve: state.outcome.summary.approve + state.outcome.summary.agree,
      reject: state.outcome.summary.reject + state.outcome.summary.block,
      abstain: state.outcome.summary.abstain,
    });
  };
  const canSubmitDecision = actor.kind === "user" && Boolean(decisionState?.canReview) && proposal.status === "OPEN" && !isArchived;
  const decisionButton = (choice: ApprovalDecisionChoice, label: string, className = "secondary small") => {
    if (!decisionState || !canSubmitDecision) return null;
    const selected = decisionState.currentMemberDecision?.choice === choice;
    return (
      <ProposalDecisionButton
        action={decideProposalApprovalAction}
        workspaceId={workspaceId}
        flowId={decisionState.flowId}
        expectedProposalUpdatedAt={proposal.updatedAt.toISOString()}
        choice={choice}
        label={selected ? t("decisionSelected", { label }) : label}
        selected={selected}
        className={className}
        errorLabel={t("decisionSubmitError")}
      />
    );
  };
  const canResolveDecisionObjection = (objection: ProposalDecisionState["openObjections"][number]) => actor.kind === "user" && Boolean(
    objection.userId === actor.user.id
      || membership?.role === "FACILITATOR"
      || membership?.role === "ADMIN",
  );
  const channelLabel = (channel: string) => {
    const labels: Record<string, string> = {
      IN_APP: t("adviceChannelInApp"),
      SLACK: t("adviceChannelSlack"),
      EMAIL: t("adviceChannelEmail"),
      COPY: t("adviceChannelCopy"),
    };
    return labels[channel] ?? channel;
  };
  const requestStatusLabel = (status: string) => {
    const labels: Record<string, string> = {
      ACTIVE: t("adviceStatusActive"),
      COMPLETED: t("adviceStatusCompleted"),
      CANCELED: t("adviceStatusCanceled"),
    };
    return labels[status] ?? status;
  };
  const requestStatusClass = (status: string) => {
    if (status === "ACTIVE") return "warning";
    if (status === "COMPLETED") return "success";
    return "";
  };
  const requestAudienceLabel = (request: (typeof adviceRequests)[number]) => {
    if (request.audienceType === "WORKSPACE") return t("adviceAudienceWorkspace");
    if (request.audienceType === "CIRCLE") return request.targetCircle ? t("targetCircle", { name: request.targetCircle.name }) : t("adviceAudienceCircle");
    const names = request.recipients.map((recipient) => recipient.member.user.displayName || recipient.member.user.email);
    return names.length > 0 ? names.join(", ") : t("adviceAudienceMembers");
  };
  const proposalPath = `/workspaces/${workspaceId}/proposals/${proposal.id}`;
  const appBaseUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ?? "";
  const proposalUrl = `${appBaseUrl}${proposalPath}`;
  const deliberationApiEndpoint = `/api/workspaces/${workspaceId}/deliberation-entries`;
  const deliberationComposer = resolveProposalDeliberationComposer({
    isArchived,
    status: proposal.status,
  });
  const deliberationEntryTypeOptions = deliberationComposer.entryTypes.map((entryType) => ({
    value: entryType,
    label: entryType === "OBJECTION" ? t("entryObjection") : t("entryReaction"),
    variant: entryType === "OBJECTION" ? "danger" as const : "secondary" as const,
  }));
  const externalResourcesApiEndpoint = `/api/workspaces/${workspaceId}/external-resources`;
  const copyableRequestMessage = (request: (typeof adviceRequests)[number]) => [
    t("adviceCopyableSubject", { title: proposal.title }),
    request.messageMd,
    request.deadlineAt ? t("adviceCopyableDeadline", { date: dateTimeLabel(request.deadlineAt) ?? "" }) : null,
    t("adviceCopyableLink", { url: adviceRequestUrl(proposalUrl, request.id) }),
  ].filter(Boolean).join("\n\n");
  const discussionEntries = mappedEntries.filter((entry) => !entry.adviceRequestId);
  const adviceRequestCards = adviceRequests.map((request) => {
    const linkedReplies = mappedEntries.filter((entry) => entry.adviceRequestId === request.id);
    return {
      id: request.id,
      audienceLabel: requestAudienceLabel(request),
      channelLabel: channelLabel(request.preferredChannel),
      statusLabel: requestStatusLabel(request.status),
      statusClass: requestStatusClass(request.status),
      deadlineLabel: request.deadlineAt ? t("adviceDeadlineTag", { date: dateTimeLabel(request.deadlineAt) ?? "" }) : null,
      reminderLabel: request.reminderAt ? t("adviceReminderMeta", { date: dateTimeLabel(request.reminderAt) ?? "" }) : null,
      requestedByLabel: t("adviceRequestedByMeta", { name: request.requestedBy.displayName || request.requestedBy.email }),
      messageMd: request.messageMd,
      copyableMessage: copyableRequestMessage(request),
      linkedRepliesCount: linkedReplies.length,
      replyThread: linkedReplies.length > 0 ? (
        <DeliberationThread
          allowObjections={proposal.status === "OPEN" && !isArchived}
          entries={linkedReplies.map((entry) => ({
            ...entry,
            canEdit: canManageEntry(entry),
            canResolve: canManageEntry(entry),
          }))}
          canResolve={!isArchived && (isAuthor || actor.kind === "agent")}
          apiEndpoint={deliberationApiEndpoint}
          hiddenFields={{ workspaceId, proposalId }}
        />
      ) : null,
      replyForm: deliberationComposer.visible && request.status === "ACTIVE" && canReplyToAdviceRequest(request) ? (
        <DeliberationComposer
          key={deliberationComposer.mode}
          apiEndpoint={deliberationApiEndpoint}
          hiddenFields={{ parentType: "PROPOSAL", parentId: proposalId, adviceRequestId: request.id }}
          targetOptions={targetOptions}
          entryTypes={deliberationEntryTypeOptions}
        />
      ) : null,
    };
  });

  await archiveRelease.finish(undefined);

  return (
    <>
      {retry && (
        <div role="alert" className="form-message form-message-error">
          {resolvedSearch.reviewUnavailable === "1" ? t("reviewUnavailable") : t("reviewChanged")}
        </div>
      )}
      <div className="nr-masthead nr-masthead-left mb-8">
        <p className="nr-meta nr-meta-flex mb-3" style={{ flexWrap: "wrap", alignItems: "center", rowGap: 4, overflowWrap: "anywhere" }}>
          <span><Link href={listHref} className="nr-link-inherit">{t("backToProposals")}</Link></span>
          {previousId && <span><Link href={reviewItemHref(`/workspaces/${workspaceId}/proposals/${previousId}`, listQuery)}>{t("reviewPrevious")}</Link></span>}
          {nextId && <span><Link href={reviewItemHref(`/workspaces/${workspaceId}/proposals/${nextId}`, listQuery)}>{t("reviewNext")}</Link></span>}
          <span>·</span>
          <span>{authorName}</span>
          <span>·</span>
          <span>{ownerText}</span>
          <span>·</span>
          <WorkItemLifecycleBadge status={proposalLifecycleStatus} label={proposalLifecycleLabel} />
          <span>·</span>
          <span>{priorityText}</span>
          <span>·</span>
          <span>
            {versionHistory.versions.length > 0 ? (
              <Link href={`/workspaces/${workspaceId}/versions?entityType=PROPOSAL&entityId=${encodeURIComponent(proposal.id)}`} className="nr-link-inherit">v{proposal.version}</Link>
            ) : (
              <>v{proposal.version}</>
            )}
          </span>
        </p>
        <div className="nr-page-header" style={{ flexWrap: "wrap", gap: 8, overflowWrap: "anywhere" }}>
          <h1 className="nr-page-title">{proposal.title}</h1>
          <span className="nr-page-date">
            {t("updatedAt", { date: ageText(proposal.updatedAt) })}
          </span>
        </div>
      </div>

      {decisionState?.needsReview && (
        <div className="nr-proposal-review-strip">
          <div>
            <strong>{t("decisionReviewNeededTitle")}</strong>
            <p>{t("decisionReviewNeededBody", { mode: decisionModeLabel(decisionState.mode) })}</p>
          </div>
          <a href="#proposal-decision" className="nr-link">{t("decisionReviewNeededAction")}</a>
        </div>
      )}

      {isArchived && (
        <ArchivedItemBanner
          archivedAt={proposal.archivedAt}
          archivedBy={archiveRecord?.archivedByLabel ?? archiveRecord?.archivedByUserId}
          archiveReason={proposal.archiveReason}
          restoreHref={isAdmin ? `/workspaces/${workspaceId}/audit?tab=archive&archiveEntityType=Proposal` : null}
        />
      )}

      <div className="nr-detail-grid">
        {/* Main Article Body */}
        <article className="nr-article">
          {proposal.summary && (
            <section
              aria-label={t("summaryTitle")}
              className="nr-summary-section"
            >
              <h2 className="nr-summary-title">
                {t("summaryTitle")}
              </h2>
              <p className="nr-summary-body">{proposal.summary}</p>
            </section>
          )}
          <MarkdownRenderer markdown={proposal.bodyMd} variant="document" className="nr-markdown" />

          {assignments.length > 0 && (
            <section className="nr-summary-section" id="proposal-work" aria-labelledby="work-title" style={{ marginTop: 24 }}>
              <h2 className="nr-summary-title" id="work-title">{t("openWork", { count: assignments.length })}</h2>
              <p className="nr-decision-copy">{t("openWorkHelp")}</p>
              <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
                {assignments.map(action => (
                  <li key={action.id} style={{ borderTop: "1px solid var(--line)" }}>
                    <Link className="nr-link" href={`/workspaces/${workspaceId}/actions/${action.id}`}
                      style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center",
                        minHeight: 44, gap: "2px 12px", overflowWrap: "anywhere" }}>
                      {action.title}
                      <span className="nr-meta">{action.status === "IN_PROGRESS" ? t("workInProgress") : t("statusOpen")}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="nr-summary-section" style={{ marginTop: 24 }}>
            <h2 className="nr-summary-title">References</h2>
            <ExternalResourceCards attachments={externalResourceAttachments} />
            {!isArchived && (
              <ExternalResourceAttachForm
                apiEndpoint={externalResourcesApiEndpoint}
                hiddenFields={{ entityType: "Proposal", entityId: proposal.id, purpose: "reference" }}
              />
            )}
          </section>

          {proposal.status === "RESOLVED" && proposal.decisionMd && (
            <section className="nr-summary-section" style={{ marginTop: 24 }}>
              <h2 className="nr-summary-title">
                {t("formDecisionNote")}
              </h2>
              <MarkdownRenderer markdown={proposal.decisionMd} variant="document" className="nr-markdown" />
              {evidence.length > 0 && (
                <div className="nr-evidence-list">
                  <strong>{tWork("resolutionEvidence")}</strong>
                  {evidence.map((row) => (
                    <Link key={row.id} href={`/workspaces/${workspaceId}/brain/sources`}>
                      {row.document.title}
                    </Link>
                  ))}
                </div>
              )}
            </section>
          )}

          <hr className="nr-divider nr-divider-lg" />

          {(canRequestAdvice || adviceRequests.length > 0 || !adviceWindow.complete || Boolean(resolvedSearch.adviceCursor) || resolvedSearch.adviceRequestId !== undefined) && (
            <WorkItemConversationSurface title={t("sectionAdviceRequests")} className="work-request-surface" anchorId="advice-requests">
              <AdviceRequestWindowNotice page={adviceWindow} path={`/workspaces/${workspaceId}/proposals/${proposalId}`} search={resolvedSearch}
                labels={{ limited: tWork("adviceWindowLimited"), older: tWork("olderAdviceRequests"), newest: tWork("newestAdviceRequests"),
                  selected: { all: tWork("allAdviceRequests"), unavailable: tWork("adviceRequestUnavailable") } }} />
              <WorkItemRequestList
                requests={adviceRequestCards}
                labels={{
                  copyableMessage: t("adviceCopyableMessage"),
                  linkedReplies: (count) => t("adviceLinkedReplies", { count }),
                  replyToRequest: t("btnReplyToAdviceRequest"),
                }}
              />
              {canRequestAdvice && (
                <details>
                  <summary className="work-request-action nr-hide-marker">{t("btnRequestAdvice")}</summary>
                  <AdviceRequestForm
                    action={requestProposalAdviceAction}
                    hiddenFields={{ workspaceId, proposalId: proposal.id }}
                    memberOptions={memberRequestOptions}
                    circleOptions={circleRequestOptions}
                    defaultAudienceType={defaultCircleValue ? "CIRCLE" : "WORKSPACE"}
                    defaultCircleId={defaultCircleValue}
                    labels={{
                      audience: t("adviceAudience"),
                      audienceMembers: t("adviceAudienceMembers"),
                      audienceCircle: t("adviceAudienceCircle"),
                      audienceWorkspace: t("adviceAudienceWorkspace"),
                      people: t("advicePeople"),
                      choosePeople: t("adviceChoosePeople"),
                      circle: t("adviceCircle"),
                      membersAudienceNote: t("adviceMembersAudienceNote"),
                      circleAudienceNote: t("adviceCircleAudienceNote"),
                      workspaceAudienceNote: t("adviceWorkspaceAudienceNote"),
                      message: t("adviceMessage"),
                      deadline: t("adviceDeadline"),
                      reminder: t("adviceReminder"),
                      preferredChannel: t("advicePreferredChannel"),
                      channelInApp: t("adviceChannelInApp"),
                      channelSlack: t("adviceChannelSlack"),
                      channelEmail: t("adviceChannelEmail"),
                      channelCopy: t("adviceChannelCopy"),
                      selectAll: tWork("selectAll"),
                      unselectAll: tWork("unselectAll"),
                      selectedCount: tWork("selectedCount", { count: "{count}" }),
                      submit: t("btnSendAdviceRequest"),
                      sending: t("btnSendingAdviceRequest"),
                      sent: t("adviceRequestSent"),
                      submitError: t("adviceRequestSubmitError"),
                      choosePeopleError: t("adviceChoosePeopleError"),
                      messageRequiredError: t("adviceMessageRequiredError"),
                      deadlineInvalidError: t("adviceDeadlineInvalidError"),
                      deadlineFutureError: t("adviceDeadlineFutureError"),
                      reminderInvalidError: t("adviceReminderInvalidError"),
                      reminderFutureError: t("adviceReminderFutureError"),
                      reminderBeforeDeadlineError: t("adviceReminderBeforeDeadlineError"),
                    }}
                  />
                </details>
              )}
            </WorkItemConversationSurface>
          )}

          <WorkItemConversationSurface title={t("sectionDeliberation")}>
            <DeliberationThread
              allowObjections={proposal.status === "OPEN" && !isArchived}
              entries={discussionEntries.map((entry) => ({
                ...entry,
                canEdit: canManageEntry(entry),
                canResolve: canManageEntry(entry),
              }))}
              canResolve={!isArchived && (isAuthor || actor.kind === "agent")}
              apiEndpoint={deliberationApiEndpoint}
              hiddenFields={{ workspaceId, proposalId }}
              emptyMessage={t("discussionEmpty")}
            />

            {deliberationComposer.visible && (
              <>
                {deliberationComposer.mode === "post-decision" && (
                  <p className="nr-meta mb-3">{t("postDecisionDiscussionNote")}</p>
                )}
                <DeliberationComposer
                  key={deliberationComposer.mode}
                  apiEndpoint={deliberationApiEndpoint}
                  hiddenFields={{ parentType: "PROPOSAL", parentId: proposalId }}
                  targetOptions={targetOptions}
                  entryTypes={deliberationEntryTypeOptions}
                />
              </>
            )}
          </WorkItemConversationSurface>
        </article>

        {/* Sidebar */}
        <aside className="nr-sidebar">
          {decisionState && (
            <section
              id="proposal-decision"
              className={`nr-decision-panel ${decisionState.needsReview ? "nr-decision-panel-needed" : ""}`}
            >
              <h3 className="nr-sidebar-title">{t("decisionTitle")}</h3>
              {assignments.length > 0 && (
                <a className="nr-link" href="#proposal-work">{t("openWork", { count: assignments.length })}</a>
              )}
              <p className="nr-decision-copy">{t("decisionAdvisoryBody")}</p>
              <div className="nr-decision-tags">
                <WorkItemBadge tone="info">{decisionModeLabel(decisionState.mode)}</WorkItemBadge>
                {decisionState.needsReview ? (
                  <WorkItemAttentionBadge>{t("decisionTagReviewRequested")}</WorkItemAttentionBadge>
                ) : decisionState.currentMemberDecision || decisionState.currentUserOpenObjectionId ? (
                  <WorkItemAttentionBadge tone="success">{t("decisionTagReviewed")}</WorkItemAttentionBadge>
                ) : (
                  <WorkItemAttentionBadge tone="info">{t("decisionTagOpen")}</WorkItemAttentionBadge>
                )}
                {decisionState.openObjections.length > 0 && (
                  <WorkItemAttentionBadge tone="danger">{t("decisionTagObjectionOpen", { count: decisionState.openObjections.length })}</WorkItemAttentionBadge>
                )}
              </div>
              <div className="nr-decision-counts">
                <strong>{decisionSummaryLabel(decisionState)}</strong>
                {decisionState.closesAt && (
                  <span>{t("decisionWindowCloses", { date: dateTimeLabel(decisionState.closesAt) ?? "" })}</span>
                )}
                {decisionState.currentMemberDecision && (
                  <span>{t("decisionCurrentChoice", { choice: decisionChoiceLabel(decisionState.currentMemberDecision.choice) })}</span>
                )}
              </div>
              <ReviewerRoster
                reviewers={decisionState.reviewers}
                proposalPath={`/workspaces/${workspaceId}/proposals/${proposalId}`}
                labels={{
                  title: t("reviewerRoster"),
                  tally: t("reviewerTally", { reviewed: decisionState.reviewers.filter((reviewer) => reviewer.choice || reviewer.hasOpenObjection).length, total: decisionState.reviewers.length }),
                  pending: t("reviewerPending"),
                  reviewed: t("decisionTagReviewed"),
                  objected: t("decisionTagObjectionOpen", { count: 1 }),
                  copyNudge: t("reviewerCopyNudge"),
                  copied: t("reviewerCopied"),
                  nudge: t("reviewerNudgeText"),
                }}
              />

              {canSubmitDecision && decisionState.mode === "CONSENT" && (
                <div className="nr-decision-actions">
                  {!decisionState.currentMemberDecision
                    && !decisionState.currentUserOpenObjectionId
                    && decisionButton("AGREE", t("decisionMarkReviewed"), "primary small")}
                  {decisionState.currentMemberDecision && (
                    <WorkItemAttentionBadge tone="success">{t("decisionMarkedReviewed")}</WorkItemAttentionBadge>
                  )}
                  {!decisionState.currentUserOpenObjectionId && (
                    <details className="nr-decision-objection-form">
                      <summary className="secondary small nr-hide-marker cursor-pointer">{t("decisionObject")}</summary>
                      <form action={createProposalObjectionAction} className="nr-form-stack mt-3">
                        <input type="hidden" name="workspaceId" value={workspaceId} />
                        <input type="hidden" name="flowId" value={decisionState.flowId} />
                        <input type="hidden" name="proposalId" value={proposal.id} />
                        <input type="hidden" name="expectedProposalUpdatedAt" value={proposal.updatedAt.toISOString()} />
                        <label>
                          {t("decisionObjectionReason")}
                          <textarea name="bodyMd" rows={4} required />
                        </label>
                        <button type="submit" className="danger small">{t("decisionObject")}</button>
                      </form>
                    </details>
                  )}
                </div>
              )}

              {canSubmitDecision && decisionState.mode !== "CONSENT" && (
                <div className="nr-decision-actions">
                  {decisionState.mode === "CONSENSUS" ? (
                    <>
                      {decisionButton("AGREE", t("decisionAgree"), "secondary small")}
                      {decisionButton("BLOCK", t("decisionBlock"), "danger small")}
                      {decisionButton("ABSTAIN", t("decisionAbstain"), "secondary small")}
                    </>
                  ) : (
                    <>
                      {decisionButton("APPROVE", t("decisionApprove"), "secondary small")}
                      {decisionButton("REJECT", t("decisionReject"), "danger small")}
                      {decisionButton("ABSTAIN", t("decisionAbstain"), "secondary small")}
                    </>
                  )}
                </div>
              )}

              {decisionState.openObjections.length > 0 && (
                <div className="nr-decision-objections">
                  <strong>{t("decisionOpenObjections")}</strong>
                  {decisionState.openObjections.map((objection) => (
                    <div key={objection.id} className="nr-decision-objection">
                      <div className="nr-item-meta">
                        {objection.user.displayName || objection.user.email} · {dateTimeLabel(objection.createdAt)}
                      </div>
                      <MarkdownRenderer markdown={objection.bodyMd} variant="compact" />
                      {canResolveDecisionObjection(objection) && (
                        <form action={resolveProposalObjectionAction}>
                          <input type="hidden" name="workspaceId" value={workspaceId} />
                          <input type="hidden" name="flowId" value={decisionState.flowId} />
                          <input type="hidden" name="objectionId" value={objection.id} />
                          <button type="submit" className="secondary small">{t("decisionResolveObjection")}</button>
                        </form>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {canManage && canOpenPrivateDraft(proposal) && (
            <div className="stack mb-8">
              <form action={submitProposalAction} className="nr-form-stack">
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="proposalId" value={proposal.id} />
                <input type="hidden" name="expectedProposalUpdatedAt" value={proposal.updatedAt.toISOString()} />
                {retry && <input type="hidden" name="reviewRetry" value="1" />}
                <button className="w-full">{t("btnOpen")}</button>
              </form>
            </div>
          )}
          {canManage && proposal.status === "OPEN" && (
            <div className="stack mb-8">
              {reviewStarted && <p className="nr-decision-copy">{t("editAfterReview")}</p>}
              <form action={returnProposalToDraftAction} className="nr-form-stack">
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="proposalId" value={proposal.id} />
                <input type="hidden" name="expectedProposalUpdatedAt" value={proposal.updatedAt.toISOString()} />
                {retry && <input type="hidden" name="reviewRetry" value="1" />}
                <button className="secondary w-full">{t("btnReturnToDraft")}</button>
              </form>
            </div>
          )}
          {canEditContent && (
            <details className="stack mb-8">
              <summary className="secondary small nr-hide-marker cursor-pointer">{t("btnEdit")}</summary>
              <WorkItemEditForm
                action={editProposalAction}
                expectedVersion={proposal.version}
                currentHref={`/workspaces/${workspaceId}/proposals/${proposal.id}`}
                submitLabel={proposal.status === "DRAFT" ? t("btnSaveDraft") : tCommon("save")}
                className="stack nr-form-section mt-3"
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
            </details>
          )}

          {canResolve && proposal.status === "OPEN" && (
            <div className="stack mb-8">
              <h3 className="nr-sidebar-title">{t("resolveProposalTitle")}</h3>
              {decisionState && (
                <p className="nr-decision-copy">{t("decisionResolveContext", { summary: decisionSummaryLabel(decisionState) })}</p>
              )}
              <WorkItemResolutionDialog
                action={resolveProposalAction}
                buttonLabel={t("btnResolve")}
                title={tWork("resolveProposalTitle")}
                noteName="decisionMd"
                noteLabel={tWork("resolutionNote")}
                notePlaceholder={t("placeholderDecisionMd")}
                hiddenFields={{ workspaceId, proposalId: proposal.id, expectedProposalUpdatedAt: proposal.updatedAt.toISOString(),
                  reviewRetry: retry ? "1" : "0" }}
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
                className="secondary small"
              />
            </div>
          )}
          
          <h3 className="nr-sidebar-title">{t("aboutTitle")}</h3>
          <div className="nr-meta mb-4">
            <strong>{t("aboutCreated")}</strong> {new Date(proposal.createdAt).toLocaleDateString()}
          </div>
          <div className="nr-meta mb-4">
            <strong>{t("formOwner")}</strong> {ownerName ?? t("formOwnerNone")}
          </div>
          {(proposal.tensions.length > 0 || otherActions.length > 0) && (
            <div className="nr-meta mb-4">
              <strong>{t("aboutRelated")}</strong>
              <div className="nr-tag-group mt-2">
                {proposal.tensions.map((tension) => (
                  <WorkItemRelationshipTag key={tension.id} href={`/workspaces/${workspaceId}/tensions/${tension.id}`}>
                    {t("tensionTag", { title: tension.title })}
                  </WorkItemRelationshipTag>
                ))}
                {otherActions.map((action) => (
                  <WorkItemRelationshipTag key={action.id} href={`/workspaces/${workspaceId}/actions/${action.id}`}>
                    {t("actionTag", { title: action.title })}
                    {action.status === "COMPLETED" && ` · ${t("workCompleted")}`}
                    {action.status === "DRAFT" && ` · ${t("statusDraft")}`}
                  </WorkItemRelationshipTag>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
