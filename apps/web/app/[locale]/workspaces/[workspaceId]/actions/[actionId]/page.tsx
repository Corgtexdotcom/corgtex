import { adviceRequestUrl } from "@/lib/workspace-entity-url";
import { TaskAgreement, taskHistoryHref } from "@/components/TaskAgreement";
import { TaskProposal } from "@/components/TaskProposal";
import { TaskHandoff } from "@/components/TaskHandoff";
import { TaskSources } from "@/components/TaskSources";
import { AdviceRequestWindowNotice, adviceRequestSelection } from "@/lib/components/AdviceRequestWindowNotice";
import Link from "next/link";
import { AppError, canOpenWorld, getAction, getActionCommitmentThreadId, ArchiveMetadataReadRelease, getWorkspaceArchiveRecord, listActionChecklistItems, listAdviceRequestWindow, listDeliberationEntries, listExternalResourceAttachments, listHumanMembers, listWorkItemEvidence, listWorkItemVersions, requireWorkspaceMembership, resolveWorkspaceModuleAccess } from "@corgtex/domain";
import { prisma } from "@corgtex/shared";
import { requirePageActor } from "@/lib/auth";
import { actionMembers } from "@/lib/action-members";
import { ConfirmSubmitButton } from "@/lib/components/ConfirmSubmitButton";
import { MarkdownRenderer } from "@/lib/components/MarkdownRenderer";
import { ActionCompletionDialog } from "../ActionCompletionDialog";
import { ArchivedItemBanner } from "@/lib/components/ArchivedItemBanner";
import { UnavailableItemStatus } from "@/lib/components/UnavailableItemStatus";
import { ExternalResourceAttachForm, ExternalResourceCards } from "@/lib/components/ExternalResourceCards";
import { KnowledgeFileUploader } from "../../KnowledgeFileUploader";
import { AdviceRequestForm } from "@/lib/components/AdviceRequestForm";
import { DeliberationComposer } from "@/lib/components/DeliberationComposer";
import { DeliberationThread } from "@/lib/components/DeliberationThread";
import { WorkItemConversationSurface, WorkItemRequestList } from "@/lib/components/WorkItemConversation";
import { WorkItemLifecycleBadge } from "@/lib/components/WorkItemControls";
import { canActorReplyToAdviceRequest } from "@/lib/advice-request-audience";
import { getDeliberationTargets } from "@/lib/deliberation-targets";
import { canOpenPrivateDraft } from "@/lib/governance-open-guards";
import { hasEligibleActionAssignee } from "../view-model";
import { appendActionReturnTo, readActionListReturnHref } from "../return-context";
import { actionCompletionAction, attachActionExternalResourceAction, createActionChecklistItemAction, deleteActionAction, deleteActionChecklistItemAction, postActionDeliberationAction, publishActionAction, requestActionInputAction, resolveActionDeliberationAction, returnActionToDraftAction, updateActionAction, updateActionChecklistItemAction, updateActionDeliberationAction } from "../../actions";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { formatWorkItemPriority, type WorkItemPriorityLabels } from "@/lib/work-item-priority";

export const dynamic = "force-dynamic";

async function archivedSafeRead<T>(isArchived: boolean, read: Promise<T>, fallback: T): Promise<T> {
  if (!isArchived) return read;
  try {
    return await read;
  } catch {
    return fallback;
  }
}

export default async function ActionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; actionId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceId, actionId } = await params;
  const resolvedSearch = searchParams ? await searchParams : {};
  const returnTo = readActionListReturnHref(workspaceId, (await searchParams)?.returnTo);
  const backHref = returnTo ?? `/workspaces/${workspaceId}/actions`;
  const editHref = (id: string) => appendActionReturnTo(`/workspaces/${workspaceId}/actions/${id}/edit`, returnTo);
  const actor = await requirePageActor();
  const archiveRelease = new ArchiveMetadataReadRelease(actor, workspaceId);
  const t = await getTranslations("actions");
  const tCommon = await getTranslations("common");
  const tWork = await getTranslations("workItems");
  const format = await getFormatter();
  const membership = await requireWorkspaceMembership({ actor, workspaceId });
  const isDemo = (await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } }))?.slug === "jnj-demo";
  let action: Awaited<ReturnType<typeof getAction>>;
  try {
    action = await getAction(actor, { workspaceId, actionId, includeArchived: true, includeTaskProposal: true, includeTaskAgreement: true, includeTaskSources: true });
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") {
      const archiveRecord = await getWorkspaceArchiveRecord(actor, {
        workspaceId,
        entityType: "Action",
        entityId: actionId,
        includePurged: true,
      });
      const canShowArchiveRecord = actor.kind === "agent" || membership?.role === "ADMIN";
      return (
        <UnavailableItemStatus
          workspaceId={workspaceId}
          entityType="Action"
          entityId={actionId}
          archiveRecord={canShowArchiveRecord ? archiveRecord : null}
          backHref={backHref}
          backLabel={t("backToActions")}
        />
      );
    }
    throw error;
  }
  const isArchived = Boolean(action.archivedAt);
  const [versionHistory, evidence, checklistItems, externalResourceAttachments, deliberationEntries, adviceWindow, archiveRecord, members] = await Promise.all([
    archivedSafeRead(isArchived, listWorkItemVersions(actor, { workspaceId, entityType: "ACTION", entityId: actionId }), {
      entityType: "Action" as const,
      entityId: actionId,
      currentVersion: action.version,
      versions: [],
    }),
    archivedSafeRead(isArchived, listWorkItemEvidence(actor, { workspaceId, entityType: "Action", entityId: actionId }), []),
    archivedSafeRead(isArchived, listActionChecklistItems(actor, { workspaceId, actionId }), []),
    archivedSafeRead(isArchived, listExternalResourceAttachments(actor, { workspaceId, entityType: "Action", entityId: actionId }), []),
    archivedSafeRead(isArchived, listDeliberationEntries(actor, { workspaceId, parentType: "ACTION", parentId: actionId }), []),
    isArchived ? Promise.resolve({ items: [], complete: true, nextCursor: null }) : listAdviceRequestWindow(actor, { workspaceId, subjectType: "ACTION", subjectId: actionId, ...adviceRequestSelection(resolvedSearch) }),
    isArchived
      ? archivedSafeRead(true, getWorkspaceArchiveRecord(actor, { workspaceId, entityType: "Action", entityId: action.id }, archiveRelease), null)
      : Promise.resolve(null),
    isArchived ? Promise.resolve([]) : listHumanMembers(workspaceId),
  ]);
  const proposalAccess = action.proposal && membership && await resolveWorkspaceModuleAccess({
    workspaceId, memberId: membership.id, role: membership.role,
  });
  const agreement = action.taskAgreement;
  const base = `/${await getLocale()}/workspaces/${encodeURIComponent(workspaceId)}`;
  const threadId = agreement && await getActionCommitmentThreadId(actor, workspaceId, action.id);
  const agreementLink = threadId && (
    <a className="nr-link underline" href={`${base}/actions/commitments?thread=${encodeURIComponent(threadId)}`}>
      {t("viewAgreedTerms")}
    </a>
  );
  const inputRequests = adviceWindow.items;
  const hasEligibleAssignee = hasEligibleActionAssignee(action.assigneeMemberId, new Set(members.map((member) => member.id)));
  const completionEvidence = evidence.filter((row) => row.purpose === "completion_evidence");
  const feedbackContextEvidence = evidence.filter((row) => row.purpose === "feedback_context");
  const referenceFiles = evidence.filter((row) => row.purpose === "reference");
  const deliberationTargets = isArchived
    ? { options: [], defaultValue: "", actorMemberId: null, actorCircleIds: [] }
    : await getDeliberationTargets({ actor, workspaceId, parentCircleId: action.circleId });
  const targetOptions = deliberationTargets.options.map((option) => ({
    ...option,
    label: option.kind === "circle"
      ? t("targetCircle", { name: option.name })
      : t("targetPerson", { name: option.name }),
  }));
  const mappedEntries = deliberationEntries.map((entry) => ({
    ...entry,
    authorName: entry.author?.displayName || entry.author?.email || "Unknown",
    authorInitials: (entry.author?.displayName || entry.author?.email || "?").substring(0, 2).toUpperCase(),
    targetLabel: entry.targetCircle
      ? t("targetCircle", { name: entry.targetCircle.name })
      : entry.targetMember
        ? t("targetPerson", { name: entry.targetMember.user.displayName || entry.targetMember.user.email })
        : null,
  }));

  const statusLabel = {
    DRAFT: t("statusDraft"),
    OPEN: t("statusOpen"),
    IN_PROGRESS: t("statusInProgress"),
    COMPLETED: t("statusCompleted"),
  }[action.status];
  const priorityLabels = {
    3: tWork("priorityUrgent"),
    2: tWork("priorityImportant"),
    1: tWork("priorityMedium"),
    0: tWork("priorityLow"),
  } satisfies WorkItemPriorityLabels;
  const priorityText = formatWorkItemPriority(action.priority, priorityLabels);
  const authorName = action.author?.displayName || action.author?.email || "Unknown";
  const { options: assignees, labelFor } = actionMembers(members);
  const assigneeName = labelFor(action.assigneeMember);
  const canManage = !isDemo && !isArchived && (actor.kind === "agent"
    || membership?.role === "ADMIN"
    || (actor.kind === "user" && action.authorUserId === actor.user.id));
  const isAdmin = !isDemo && (actor.kind === "agent" || membership?.role === "ADMIN");
  const actorUserId = actor.kind === "user" ? actor.user.id : null;
  const actorMemberId = deliberationTargets.actorMemberId;
  const actorCircleIds = new Set(deliberationTargets.actorCircleIds);
  const isParentResponsible = Boolean(
    actorUserId && action.authorUserId === actorUserId
      || actorMemberId && action.assigneeMemberId === actorMemberId,
  );
  const canManageEntry = (entry: (typeof deliberationEntries)[number]) => !isDemo && !isArchived && Boolean(
    isAdmin
      || (actorUserId && entry.authorUserId === actorUserId)
      || isParentResponsible
      || (actorMemberId && entry.targetMemberId === actorMemberId)
      || (entry.targetCircleId && actorCircleIds.has(entry.targetCircleId)),
  );
  const canCollaborateOnSubmittedAction = !action.isPrivate && (actor.kind === "agent" || Boolean(membership?.isActive));
  const canEditContent = !isDemo && !isArchived && (action.status === "DRAFT"
    ? canManage
    : (action.status === "OPEN" || action.status === "IN_PROGRESS") && canCollaborateOnSubmittedAction);
  const canRequestInput = !isDemo && !isArchived
    && (action.status === "OPEN" || action.status === "IN_PROGRESS")
    && !action.isPrivate
    && (canManage || isParentResponsible);
  const memberRequestOptions = assignees.map(({ id, label }) => ({ value: id, label }));
  const circleRequestOptions = targetOptions
    .filter((option) => option.kind === "circle")
    .map((option) => ({ value: option.value.slice("circle:".length), label: option.name }));
  const defaultCircleValue = action.circleId && circleRequestOptions.some((option) => option.value === action.circleId)
    ? action.circleId
    : circleRequestOptions[0]?.value ?? "";
  const dateTimeLabel = (value: Date | string | null | undefined) => value
    ? format.dateTime(new Date(value), { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })
    : null;
  const channelLabel = (channel: string) => {
    const labels: Record<string, string> = {
      IN_APP: t("inputChannelInApp"),
      SLACK: t("inputChannelSlack"),
      EMAIL: t("inputChannelEmail"),
      COPY: t("inputChannelCopy"),
    };
    return labels[channel] ?? channel;
  };
  const requestStatusLabel = (requestStatus: string) => {
    const labels: Record<string, string> = {
      ACTIVE: t("inputStatusActive"),
      COMPLETED: t("inputStatusCompleted"),
      CANCELED: t("inputStatusCanceled"),
    };
    return labels[requestStatus] ?? requestStatus;
  };
  const requestStatusClass = (requestStatus: string) => {
    if (requestStatus === "ACTIVE") return "warning";
    if (requestStatus === "COMPLETED") return "success";
    return "";
  };
  const actionPath = `/workspaces/${workspaceId}/actions/${action.id}`;
  const appBaseUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ?? "";
  const actionUrl = `${appBaseUrl}${actionPath}`;
  const requestAudienceLabel = (request: (typeof inputRequests)[number]) => {
    if (request.audienceType === "WORKSPACE") return t("inputAudienceWorkspace");
    if (request.audienceType === "CIRCLE") return request.targetCircle ? t("targetCircle", { name: request.targetCircle.name }) : t("inputAudienceCircle");
    const names = request.recipients.map((recipient) => labelFor(recipient.member));
    return names.length > 0 ? names.join(", ") : t("inputAudienceMembers");
  };
  const copyableRequestMessage = (request: (typeof inputRequests)[number]) => [
    t("inputCopyableSubject", { title: action.title }),
    request.messageMd,
    request.deadlineAt ? t("inputCopyableDeadline", { date: dateTimeLabel(request.deadlineAt) ?? "" }) : null,
    t("inputCopyableLink", { url: adviceRequestUrl(actionUrl, request.id) }),
  ].filter(Boolean).join("\n\n");
  const discussionEntries = mappedEntries.filter((entry) => !entry.adviceRequestId);
  const visibleProposal = (proposalAccess?.proposals ?? "none") === "none" ? null : action.taskProposal;
  const replyContext = <>
    <a href={base + "/actions/" + encodeURIComponent(actionId)} target="_blank" rel="noopener noreferrer">
      {action.title} ({t("reviewNewTab")})
    </a>
    {visibleProposal && <TaskProposal base={base} proposal={visibleProposal} newTab />}
    <TaskSources base={base} batches={action.taskBatches} practices={action.taskPractices} newTab />
  </>;
  const inputRequestCards = inputRequests.map((request) => {
    const linkedReplies = mappedEntries.filter((entry) => entry.adviceRequestId === request.id);
    const canReply = !isDemo && !isArchived && request.status === "ACTIVE"
      && (action.status === "OPEN" || action.status === "IN_PROGRESS" || action.status === "COMPLETED")
      && canActorReplyToAdviceRequest(request, { userId: actorUserId, memberId: actorMemberId, circleIds: actorCircleIds });
    return {
      id: request.id,
      audienceLabel: requestAudienceLabel(request),
      channelLabel: channelLabel(request.preferredChannel),
      statusLabel: requestStatusLabel(request.status),
      statusClass: requestStatusClass(request.status),
      deadlineLabel: request.deadlineAt ? t("inputDeadlineTag", { date: dateTimeLabel(request.deadlineAt) ?? "" }) : null,
      reminderLabel: request.reminderAt ? t("inputReminderMeta", { date: dateTimeLabel(request.reminderAt) ?? "" }) : null,
      requestedByLabel: t("inputRequestedByMeta", { name: request.requestedBy.displayName || request.requestedBy.email }),
      messageMd: request.messageMd,
      copyableMessage: copyableRequestMessage(request),
      linkedRepliesCount: linkedReplies.length,
      replyThread: linkedReplies.length > 0 ? (
        <DeliberationThread
          entries={linkedReplies.map((entry) => ({
            ...entry,
            canEdit: canManageEntry(entry),
            canResolve: canManageEntry(entry),
          }))}
          canResolve={false}
          resolveAction={resolveActionDeliberationAction}
          updateAction={updateActionDeliberationAction}
          hiddenFields={{ workspaceId, parentId: actionId }}
        />
      ) : null,
      replyForm: canReply ? (
        <DeliberationComposer
          key={actorMemberId}
          postAction={postActionDeliberationAction}
          taskContext={replyContext}
          hiddenFields={{
            workspaceId, parentId: actionId, adviceRequestId: request.id, memberId: actorMemberId!,
            expectedVersion: String(action.version), expectedUpdatedAt: action.updatedAt.toISOString(),
            expectedBatchRevision: action.taskBatchRevision ?? "", expectedPracticeRevision: action.taskPracticeRevision ?? "",
            expectedProposalRevision: visibleProposal?.revision ?? "",
          }}
          targetOptions={targetOptions}
          entryTypes={[
            { value: "REACTION", label: t("entryReaction"), variant: "secondary" },
            { value: "OBJECTION", label: t("entryObjection"), variant: "danger" },
          ]}
        />
      ) : null,
    };
  });

  await archiveRelease.finish(undefined);

  return (
    <>
      <header className="nr-masthead" style={{ textAlign: "left", marginBottom: 32 }}>
        <div style={{ marginBottom: 16 }}>
          <Link href={backHref} style={{ textDecoration: "none", color: "var(--muted)" }}>
            {t("backToActions")}
          </Link>
        </div>
        <h1 style={{ border: "none", padding: 0, margin: 0, fontSize: "2rem" }}>
          {action.title}
        </h1>
        <div className="nr-masthead-meta" style={{ marginTop: 12 }}>
          <WorkItemLifecycleBadge status={action.status} label={statusLabel} />
          <span>{t("metaCreator", { name: authorName })}</span>
          {assigneeName && <span>{t("metaAssignee", { name: assigneeName })}</span>}
          <span>{priorityText}</span>
          <span>{t("createdLabel", { date: format.dateTime(new Date(action.createdAt), { dateStyle: "medium" }) })}</span>
          <span>
            {versionHistory.versions.length > 0 ? (
              <Link href={taskHistoryHref(base, action.id)}>v{action.version}</Link>
            ) : (
              <>v{action.version}</>
            )}
          </span>
          {action.proposal && (proposalAccess?.proposals ?? "none") !== "none" && (
            <span>
              {action.taskProposal ? <TaskProposal base={base} proposal={action.taskProposal} /> :
                <Link href={`/workspaces/${workspaceId}/proposals/${action.proposal.id}`}>{t("metaLinkedToProposal", { title: action.proposal.title })}</Link>}
            </span>
          )}
        </div>
      </header>

      {isArchived && (
        <ArchivedItemBanner
          archivedAt={action.archivedAt}
          archivedBy={archiveRecord?.archivedByLabel ?? archiveRecord?.archivedByUserId}
          archiveReason={action.archiveReason}
          restoreHref={isAdmin ? `/workspaces/${workspaceId}/audit?tab=archive&archiveEntityType=Action` : null}
        />
      )}

      {!isDemo && !isArchived && (canManage || canEditContent || action.status === "OPEN" || action.status === "IN_PROGRESS") && (
        <section className="ws-section" style={{ marginBottom: 24 }}>
          <div className="actions-inline">
            {canManage && canOpenPrivateDraft(action) && hasEligibleAssignee && (
              <form action={publishActionAction}>
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="actionId" value={action.id} />
                <button type="submit" className="primary small">{t("btnOpen")}</button>
              </form>
            )}
            {canManage && canOpenPrivateDraft(action) && !hasEligibleAssignee && (
              <Link href={editHref(action.id)} className="secondary small">
                {t("assignBeforeOpen")}
              </Link>
            )}
            {action.status === "OPEN" && hasEligibleAssignee && (
              <form action={updateActionAction}>
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="actionId" value={action.id} />
                <input type="hidden" name="status" value="IN_PROGRESS" />
                <button type="submit" className="primary small">{t("btnStart")}</button>
              </form>
            )}
            {(action.status === "OPEN" || action.status === "IN_PROGRESS") && hasEligibleAssignee && (
              <ActionCompletionDialog action={actionCompletionAction} workspaceId={workspaceId} actionId={action.id}
              />
            )}
            {canManage && (action.status === "OPEN" || action.status === "IN_PROGRESS") && (
              <form action={returnActionToDraftAction}>
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="actionId" value={action.id} />
                <button type="submit" className="secondary small">{t("btnReturnToDraft")}</button>
              </form>
            )}
            {canEditContent && (
              <Link href={editHref(action.id)} className="secondary small">
                {t("btnEdit")}
              </Link>
            )}
            <form action={deleteActionAction}>
              <input type="hidden" name="workspaceId" value={workspaceId} />
              <input type="hidden" name="actionId" value={action.id} />
              <ConfirmSubmitButton className="secondary small danger" confirmMessage={t("confirmArchive")}>
                {t("btnDelete")}
              </ConfirmSubmitButton>
            </form>
          </div>
        </section>
      )}

      <section className="ws-section" style={{ marginBottom: 48 }}>
        <h2 className="nr-section-header">{t("sectionNotes")}</h2>
        {action.hasPrivateNote && <TaskHandoff batches={action.taskBatches} workspaceId={workspaceId} actionId={action.id}
          version={action.version} updatedAt={action.updatedAt.toISOString()} />}
        <TaskSources base={base} batches={action.taskBatches} practices={action.taskPractices} reviews={action.taskReviews} />
        {(!!action.taskPractices?.length || !!action.taskReviews?.length) && action.assigneeMemberId === membership?.id
          && (action.status === "OPEN" || action.status === "IN_PROGRESS") && await canOpenWorld(actor, workspaceId) && (
          <a className="nr-link" href={base + "/world?action=" + encodeURIComponent(action.id)}>{t("openInWorld")}</a>
        )}
        {agreement && (
          <TaskAgreement agreement={agreement} historyHref={versionHistory.versions.length ? taskHistoryHref(base, action.id) : undefined}>
            {agreementLink}
          </TaskAgreement>
        )}
        <div className="nr-item">
          {action.bodyMd ? (
            <MarkdownRenderer markdown={action.bodyMd} variant="document" />
          ) : (
            <em className="muted">{t("noNotes")}</em>
          )}
        </div>
      </section>

      {(checklistItems.length > 0 || canEditContent) && (
        <section className="ws-section" id="checklist" style={{ marginBottom: 48 }}>
          <h2 className="nr-section-header">{t("sectionChecklist")}</h2>
          <div className="nr-item nr-action-checklist">
            {checklistItems.length > 0 ? (
              <div className="nr-action-checklist-list">
                {checklistItems.map((item) => (
                  <div className="nr-action-checklist-row" key={item.id}>
                    {canEditContent ? (
                      <form action={updateActionChecklistItemAction}>
                        <input type="hidden" name="workspaceId" value={workspaceId} />
                        <input type="hidden" name="checklistItemId" value={item.id} />
                        <input type="hidden" name="completed" value={item.completedAt ? "false" : "true"} />
                        <button
                          type="submit"
                          className={`nr-action-checklist-toggle ${item.completedAt ? "nr-action-checklist-toggle-done" : ""}`}
                          aria-label={item.completedAt ? t("checklistMarkOpen") : t("checklistMarkDone")}
                        >
                          {item.completedAt ? "✓" : ""}
                        </button>
                      </form>
                    ) : (
                      <span
                        className={`nr-action-checklist-toggle ${item.completedAt ? "nr-action-checklist-toggle-done" : ""}`}
                        aria-hidden="true"
                      >
                        {item.completedAt ? "✓" : ""}
                      </span>
                    )}
                    {canEditContent ? (
                      <details className="nr-action-checklist-title-editor">
                        <summary className={`nr-hide-marker nr-action-checklist-title ${item.completedAt ? "nr-action-checklist-title-done" : ""}`}>
                          {item.title}
                        </summary>
                        <div className="nr-action-checklist-edit-panel">
                          <form action={updateActionChecklistItemAction} className="nr-action-checklist-title-form">
                            <input type="hidden" name="workspaceId" value={workspaceId} />
                            <input type="hidden" name="checklistItemId" value={item.id} />
                            <input name="title" defaultValue={item.title} aria-label={t("checklistItemTitle")} />
                            <button type="submit" className="secondary small">{tCommon("save")}</button>
                          </form>
                          <form action={deleteActionChecklistItemAction}>
                            <input type="hidden" name="workspaceId" value={workspaceId} />
                            <input type="hidden" name="checklistItemId" value={item.id} />
                            <button type="submit" className="secondary small danger">{t("checklistDelete")}</button>
                          </form>
                        </div>
                      </details>
                    ) : (
                      <span className={`nr-action-checklist-title ${item.completedAt ? "nr-action-checklist-title-done" : ""}`}>{item.title}</span>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">{t("checklistEmpty")}</p>
            )}
            {canEditContent && (
              <form action={createActionChecklistItemAction} className="nr-action-checklist-add">
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <input type="hidden" name="actionId" value={action.id} />
                <label>
                  {t("checklistAddItem")}
                  <input name="title" required />
                </label>
                <button type="submit" className="secondary small">{t("checklistAdd")}</button>
              </form>
            )}
          </div>
        </section>
      )}

      <section className="ws-section" style={{ marginBottom: 48 }}>
        <h2 className="nr-section-header">References</h2>
        {!isDemo && <p className="nr-item-meta">{t("referenceSourcesHint")}</p>}
        {referenceFiles.length > 0 && (
          <div className="nr-evidence-list">
            {referenceFiles.map((row) => (
              <Link key={row.id} href={`/workspaces/${workspaceId}/brain/sources`}>{row.document.title}</Link>
            ))}
          </div>
        )}
        <ExternalResourceCards attachments={externalResourceAttachments} />
        {canEditContent && (
          <KnowledgeFileUploader
            workspaceId={workspaceId}
            actionReferenceId={action.id}
            defaultSource="action-reference"
            showFolderSelect={false}
          />
        )}
        {!isDemo && !isArchived && (
          <ExternalResourceAttachForm
            action={attachActionExternalResourceAction}
            hiddenFields={{ workspaceId, actionId: action.id }}
          />
        )}
      </section>

      {feedbackContextEvidence.length > 0 && (
        <section className="ws-section" style={{ marginBottom: 48 }}>
          <h2 className="nr-section-header">{tWork("feedbackContext")}</h2>
          <div className="nr-item">
            <div className="nr-evidence-list">
              {feedbackContextEvidence.map((row) => (
                <Link key={row.id} href={`/workspaces/${workspaceId}/brain/sources`}>
                  {row.document.title}
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      {(canRequestInput || inputRequests.length > 0 || !adviceWindow.complete || Boolean(resolvedSearch.adviceCursor) || resolvedSearch.adviceRequestId !== undefined) && (
        <WorkItemConversationSurface title={t("sectionInputRequests")} className="work-request-surface" anchorId="advice-requests">
          <AdviceRequestWindowNotice page={adviceWindow} path={`/workspaces/${workspaceId}/actions/${actionId}`} search={resolvedSearch}
            labels={{ limited: tWork("adviceWindowLimited"), older: tWork("olderAdviceRequests"), newest: tWork("newestAdviceRequests"),
              selected: { all: tWork("allAdviceRequests"), unavailable: tWork("adviceRequestUnavailable") } }} />
          <WorkItemRequestList
            requests={inputRequestCards}
            labels={{
              copyableMessage: t("inputCopyableMessage"),
              linkedReplies: (count) => t("inputLinkedReplies", { count }),
              replyToRequest: t("btnReplyToInputRequest"),
            }}
          />
          {canRequestInput && (
            <details>
              <summary className="work-request-action nr-hide-marker">{t("btnRequestInput")}</summary>
              <AdviceRequestForm
                action={requestActionInputAction}
                hiddenFields={{ workspaceId, actionId: action.id }}
                memberOptions={memberRequestOptions}
                circleOptions={circleRequestOptions}
                defaultAudienceType={defaultCircleValue ? "CIRCLE" : "WORKSPACE"}
                defaultCircleId={defaultCircleValue}
                labels={{
                  audience: t("inputAudience"),
                  audienceMembers: t("inputAudienceMembers"),
                  audienceCircle: t("inputAudienceCircle"),
                  audienceWorkspace: t("inputAudienceWorkspace"),
                  people: t("inputPeople"),
                  choosePeople: t("inputChoosePeople"),
                  circle: t("inputCircle"),
                  membersAudienceNote: t("inputMembersAudienceNote"),
                  circleAudienceNote: t("inputCircleAudienceNote"),
                  workspaceAudienceNote: t("inputWorkspaceAudienceNote"),
                  message: t("inputMessage"),
                  deadline: t("inputDeadline"),
                  reminder: t("inputReminder"),
                  preferredChannel: t("inputPreferredChannel"),
                  channelInApp: t("inputChannelInApp"),
                  channelSlack: t("inputChannelSlack"),
                  channelEmail: t("inputChannelEmail"),
                  channelCopy: t("inputChannelCopy"),
                  selectAll: tWork("selectAll"),
                  unselectAll: tWork("unselectAll"),
                  selectedCount: tWork("selectedCount", { count: "{count}" }),
                  submit: t("btnSendInputRequest"),
                  sending: t("btnSendingInputRequest"),
                  sent: t("inputRequestSent"),
                  submitError: t("inputRequestSubmitError"),
                  choosePeopleError: t("inputChoosePeopleError"),
                  messageRequiredError: t("inputMessageRequiredError"),
                  deadlineInvalidError: t("inputDeadlineInvalidError"),
                  deadlineFutureError: t("inputDeadlineFutureError"),
                  reminderInvalidError: t("inputReminderInvalidError"),
                  reminderFutureError: t("inputReminderFutureError"),
                  reminderBeforeDeadlineError: t("inputReminderBeforeDeadlineError"),
                }}
              />
            </details>
          )}
        </WorkItemConversationSurface>
      )}

      <WorkItemConversationSurface title={t("sectionDiscussion")}>
        <DeliberationThread
          entries={discussionEntries.map((entry) => ({
            ...entry,
            canEdit: canManageEntry(entry),
            canResolve: canManageEntry(entry),
          }))}
          canResolve={false}
          resolveAction={resolveActionDeliberationAction}
          updateAction={updateActionDeliberationAction}
          hiddenFields={{ workspaceId, parentId: actionId }}
          emptyMessage={t("discussionEmpty")}
        />
        {!isDemo && !isArchived && (action.status === "OPEN" || action.status === "IN_PROGRESS") && (
          <DeliberationComposer
            postAction={postActionDeliberationAction}
            hiddenFields={{ workspaceId, parentId: actionId }}
            targetOptions={targetOptions}
            entryTypes={[
              { value: "REACTION", label: t("entryReaction"), variant: "secondary" },
              { value: "OBJECTION", label: t("entryObjection"), variant: "danger" },
            ]}
          />
        )}
      </WorkItemConversationSurface>

      {action.status === "COMPLETED" && action.completedVia && (
        <section id="completion" tabIndex={-1} className="ws-section" style={{ marginBottom: 48, scrollMarginTop: 96 }}>
          <h2 className="nr-section-header">{t("sectionCompletion")}</h2>
          <div className="nr-item">
            <MarkdownRenderer markdown={action.completedVia} variant="document" />
            {agreementLink}
            {completionEvidence.length > 0 && (
              <div className="nr-evidence-list">
                <strong>{tWork("completionEvidence")}</strong>
                {completionEvidence.map((row) => (
                  <Link key={row.id} href={`/workspaces/${workspaceId}/brain/sources`}>
                    {row.document.title}
                  </Link>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}
