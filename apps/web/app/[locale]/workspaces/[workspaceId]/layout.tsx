import { Fragment, Suspense, type ComponentProps } from "react";
import { notificationUnreadCountLabel } from "@/lib/notification-count";
import { isGlobalOperator, listActorWorkspaces, getUnreadNotificationSummary, listRecentConversations, listDailyCompanyUnderstandingQuestions, requireWorkspaceMembership, getMemberInvitePolicy, getMeetingRecorderConfig, getUserWorkspaceOnboardingState, getAiWorkspaceSelectionState, resolveWorkspaceModuleAccess, getWorkspaceInitialKnowledgeSummary, SELF_SERVE_WORKSPACE_TOUR_KEY, SELF_SERVE_WORKSPACE_TOUR_VERSION } from "@corgtex/domain";
import { workspaceBranding, prisma } from "@corgtex/shared";
import type { AppActor } from "@corgtex/shared";
import { getReadableKnowledgeChunkSummary } from "@corgtex/knowledge";
import type { Metadata } from "next";
import { logoutAction, requirePageActor } from "@/lib/auth";
import { filterWorkspacesForDeploymentScope } from "@/lib/deployment-workspace-scope";
import { DemoTour } from "./DemoTour";
import { DemoBanner } from "./DemoBanner";
import { WorkspaceOnboardingTour } from "./WorkspaceOnboardingTour";
import { getTranslations } from "next-intl/server";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { ThemeToggle } from "../../../ThemeToggle";
import { DesktopWorkspaceNav } from "./DesktopWorkspaceNav";
import { buildWorkspaceCapabilities } from "@/lib/workspace-capabilities";
import { filterNavGroupsByWorkspaceAccess, getWorkspaceFeatureFlags } from "@/lib/workspace-feature-flags";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { accessibleSwitcherWorkspaces } from "./workspace-switcher-access";
import { MobileWorkspaceShell } from "./MobileWorkspaceShell";
import { getControlPlaneHref } from "@/lib/control-plane-url";
import { WorkspaceAddMenu } from "./WorkspaceAddMenu";
import { WorkspaceChatRail } from "./WorkspaceChatRail";
import { WorkspaceIntercomMessenger } from "./WorkspaceIntercomMessenger";
import { ProductFeedbackWidget } from "./ProductFeedbackWidget";
import { WorkspaceNavIcon, WorkspaceUtilityIcon } from "./WorkspaceNavIcon";
import type { AiWorkspaceLaunchState } from "@/lib/ai-workspace-launch";
import { getMobileCaptureActions } from "@/lib/workspace-add-actions";
import { getProductFeedbackTargetWorkspace } from "@/lib/product-feedback";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { canOpenWorld, hasActiveWorkspaceSupport } from "@corgtex/domain";
import { LifeBuoy } from "lucide-react";

export const dynamic = "force-dynamic";

type Workspace = Awaited<ReturnType<typeof listActorWorkspaces>>[number];

import { WORKSPACE_NAV_GROUPS as navGroups } from "@/lib/nav-config";
import { withMemberViews } from "./member-navigation";

function localizedPath(path: string, locale: string) {
  return `/${locale}${path}`;
}

async function hasWorkspaceInitialKnowledge(actor: AppActor, workspaceId: string) {
  const sourceSummary = await getWorkspaceInitialKnowledgeSummary(actor, workspaceId);
  if (sourceSummary.found || !sourceSummary.complete) return true;
  const summary = await getReadableKnowledgeChunkSummary(actor, workspaceId, { sourceTypes: ["DOCUMENT", "MEETING"] });
  // Incomplete discovery must not send an established workspace back to onboarding.
  return summary.count > 0 || !summary.complete;
}

async function OnboardingTourAfterKnowledge({
  knowledge, ...tourProps
}: Omit<ComponentProps<typeof WorkspaceOnboardingTour>, "hasInitialKnowledge"> & { knowledge: Promise<boolean> }) {
  return <WorkspaceOnboardingTour {...tourProps} hasInitialKnowledge={await knowledge} />;
}

function syncSettingsRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function syncSettingsStringList(value: unknown) {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export async function generateMetadata({ params }: { params: Promise<{ locale: string; workspaceId: string }> }): Promise<Metadata> {
  const { workspaceId } = await params;
  const actor = await requirePageActor();
  await requireWorkspaceMembership({ actor, workspaceId });
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true, name: true } });
  if (!workspace) return { title: "Corgtex" };
  const branding = workspaceBranding(workspace);
  return { title: branding.pageTitle };
}

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string; workspaceId: string }>;
}) {
  const { locale, workspaceId } = await params;
  const actor = await requirePageActor();
  const userId = actor.kind === "user" ? actor.user.id : null;
  const workspaces = filterWorkspacesForDeploymentScope(await listActorWorkspaces(actor));
  const switchableWorkspaces = (await accessibleSwitcherWorkspaces(actor, workspaces))
    .map(({ id, name, slug }) => ({ id, name, slug, ...workspaceBranding({ name, slug }) }));
  const current = workspaces.find((w: Workspace) => w.id === workspaceId);
  if (!current) {
    redirect(localizedPath(workspaces[0] ? `/workspaces/${workspaces[0].id}` : "/find-account", locale));
  }

  const [unreadSummary, conversationsResult, dailyQuestions, featureFlags, membership, invitePolicy, workspaceRuntime, onboardingState, googleConnection, productFeedbackTarget, hasSupportAccess] = await Promise.all([
    userId ? getUnreadNotificationSummary(actor, workspaceId) : Promise.resolve({ count: 0, complete: true, available: true }),
    listRecentConversations(actor, workspaceId, { take: 30 }).catch(() => ({ items: [], complete: false })),
    userId ? listDailyCompanyUnderstandingQuestions(actor, { workspaceId, take: 3 }).catch(() => []) : Promise.resolve([]),
    getWorkspaceFeatureFlags(workspaceId),
    requireWorkspaceMembership({ actor, workspaceId }),
    getMemberInvitePolicy(workspaceId).catch(() => null),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { plan: true } }),
    actor.kind === "user" ? getUserWorkspaceOnboardingState(actor, {
      workspaceId,
      tourKey: SELF_SERVE_WORKSPACE_TOUR_KEY,
      tourVersion: SELF_SERVE_WORKSPACE_TOUR_VERSION,
    }).catch(() => null) : Promise.resolve(null),
    userId ? prisma.oAuthConnection.findFirst({
      where: {
        userId,
        provider: "GOOGLE",
        status: { not: "DISCONNECTED" },
        OR: [
          { workspaceId },
          { workspaceId: null },
        ],
      },
      orderBy: { updatedAt: "desc" },
      select: {
        scopes: true,
        syncSettings: true,
      },
    }).catch(() => null) : Promise.resolve(null),
    getProductFeedbackTargetWorkspace().catch(() => null),
    hasActiveWorkspaceSupport(actor),
  ]);
  const conversations = conversationsResult.items;
  const capabilities = buildWorkspaceCapabilities({ featureFlags, role: membership?.role ?? null });
  const moduleAccess = await resolveWorkspaceModuleAccess({
    workspaceId,
    memberId: membership?.id ?? null,
    role: membership?.role ?? null,
  }).catch(() => undefined);
  const allowedNavGroups = filterNavGroupsByWorkspaceAccess(navGroups, featureFlags, capabilities, moduleAccess);
  const tNav = await getTranslations("nav");
  const tCommon = await getTranslations("common");
  const headersList = await headers();
  const host = headersList.get("host") || "localhost:3000";
  const protocol = host.includes("localhost") ? "http" : "https";
  const origin = `${protocol}://${host}`;
  const connectorUrl = getWorkspaceMcpInstallUrl(workspaceId);
  const controlPlaneHref = getControlPlaneHref("/control-plane", locale);
  const isDemo = current?.slug === "jnj-demo";
  const memberHome = process.env.CORGTEX_MEMBER_HOME === "1" && !isDemo
    && actor.kind === "user" && !actor.user.isSupportAccount && membership?.id && membership.id !== "global-operator"
    && moduleAccess?.actions && moduleAccess.actions !== "none"
    && !await prisma.workspaceSupportGrant.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: actor.user.id } }, select: { role: true },
    });
  const world = process.env.CORGTEX_WORLD === "1" && !isDemo && !!moduleAccess?.actions
    && moduleAccess.actions !== "none" && await canOpenWorld(actor, workspaceId);
  const visibleNavGroups = withMemberViews(allowedNavGroups, process.env.CORGTEX_PRACTICES === "1",
    { home: Boolean(memberHome), world });
  const showPlatformAdmin = isGlobalOperator(actor);
  const showSelfServeOnboarding = !isDemo && workspaceRuntime?.plan !== "ENTERPRISE_MANAGED" && Boolean(onboardingState);
  const intercomConfigured = Boolean(process.env.NEXT_PUBLIC_INTERCOM_APP_ID);
  const googleScopes = (googleConnection?.scopes ?? []).join(" ").toLowerCase();
  const googleDocuments = syncSettingsRecord(syncSettingsRecord(googleConnection?.syncSettings).documents);
  const googleDrivePicker = {
    clientId: process.env.GOOGLE_CLIENT_ID ?? null,
    developerKey: process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY ?? null,
    appId: process.env.NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER ?? null,
    hasDocumentScope: googleScopes.includes("drive.file") || googleScopes.includes("drive.readonly"),
    initialSelectedIds: syncSettingsStringList(googleDocuments.selectedDriveIds ?? googleDocuments.selectedDocumentIds),
  };
  const meetingRecorderConfig = !isDemo && featureFlags.MEETING_RECORDERS
    ? await getMeetingRecorderConfig(actor, workspaceId).catch(() => null)
    : null;
  const meetingRecorderEnabled = Boolean(
    featureFlags.MEETING_RECORDERS && meetingRecorderConfig?.featureEnabled && meetingRecorderConfig.config.enabled,
  );
  const aiWorkspaceSelection = await getAiWorkspaceSelectionState(actor, workspaceId)
    .catch(() => ({ activeProviderKey: null, providers: [], connections: [] }));
  const aiWorkspaceState: AiWorkspaceLaunchState = {
    activeProviderKey: aiWorkspaceSelection.activeProviderKey,
    connections: aiWorkspaceSelection.connections.map((connection) => ({
      providerKey: connection.providerKey,
      healthStatus: connection.healthStatus,
      isDefault: connection.isDefault,
      connectedAt: connection.connectedAt?.toISOString() ?? null,
      lastCheckedAt: connection.lastCheckedAt?.toISOString() ?? null,
      verificationSource: connection.verificationSource,
    })),
    providers: aiWorkspaceSelection.providers.map((provider) => ({
      key: provider.key,
      label: provider.label,
      shortLabel: provider.shortLabel,
      outcome: provider.outcome,
      description: provider.description,
      recommendedDefault: provider.recommendedDefault,
      freeDefault: provider.freeDefault,
      setupVariants: provider.setupVariants.map((variant) => ({
        variantKey: variant.variantKey,
        label: variant.label,
        audience: variant.audience,
        primaryAction: variant.primaryAction,
        manualSteps: [...variant.manualSteps],
        limitations: [...variant.limitations],
        verificationPrompt: variant.verificationPrompt,
      })),
    })),
  };
  const captureActions = getMobileCaptureActions({
    workspaceId,
    featureFlags,
    role: membership?.role ?? null,
    invitePolicy,
    meetingRecorderEnabled,
    isDemo,
  });
  const conversationSummaries = conversations.map((c: any) => ({
    id: c.id,
    topic: c.topic,
    agentKey: c.agentKey,
    status: c.status,
    updatedAt: c.updatedAt.toISOString(),
    lastMessage: c.turns?.[0]?.assistantMessage?.slice(0, 100) ?? null,
  }));
  const mobileUtilityActions = (
    <>
      {hasSupportAccess && <a href={localizedPath("/support", locale)} className="mobile-utility-action">
        <LifeBuoy className="mobile-more-icon" />
        <span>Workspace Support</span>
      </a>}
      {showPlatformAdmin && (
        <a href={controlPlaneHref} className="mobile-utility-action">
          <WorkspaceUtilityIcon name="platformAdmin" className="mobile-more-icon" />
          <span>{tNav("platformAdmin")}</span>
        </a>
      )}
      {featureFlags.MULTILINGUAL && <LanguageSwitcher variant="mobile" />}
      <a href={`/workspaces/${workspaceId}/settings?tab=user`} className="mobile-utility-action">
        <WorkspaceNavIcon name="settings" className="mobile-more-icon" />
        <span>{tNav("settings")} (User)</span>
      </a>
      <form action={logoutAction} className="mobile-utility-form">
        <button type="submit" className="mobile-utility-action">
          <WorkspaceUtilityIcon name="logout" className="mobile-more-icon" />
          <span>{tCommon("logout")}</span>
        </button>
      </form>
    </>
  );

  return (
    <div className="ws-layout" key={workspaceId}>
      <MobileWorkspaceShell
        key={workspaceId}
        workspaces={switchableWorkspaces}
        workspaceId={workspaceId}
        navGroups={visibleNavGroups}
        unreadCount={unreadSummary.count}
          unreadCountLabel={notificationUnreadCountLabel(unreadSummary)}
        conversations={conversationSummaries}
        historyLimited={!conversationsResult.complete}
        aiWorkspaceState={aiWorkspaceState}
        captureActions={captureActions}
        utilityActions={mobileUtilityActions}
        readOnly={isDemo}
      />
      <aside className="ws-sidebar">
        <div className="ws-sidebar-header">
          <WorkspaceSwitcher workspaceId={workspaceId} workspaces={switchableWorkspaces} />
        </div>

        <DesktopWorkspaceNav
          workspaceId={workspaceId}
          navGroups={visibleNavGroups}
          unreadCount={unreadSummary.count}
          unreadCountLabel={notificationUnreadCountLabel(unreadSummary)}
          showPlatformAdmin={showPlatformAdmin}
          controlPlaneHref={controlPlaneHref}
        />

        <div className="ws-sidebar-footer">
          {hasSupportAccess && <a href={localizedPath("/support", locale)} className="ws-nav-link">
            <LifeBuoy className="h-4 w-4" />
            <span>Workspace Support</span>
          </a>}
          {featureFlags.MULTILINGUAL && <LanguageSwitcher />}
          <ThemeToggle />
          <WorkspaceIntercomMessenger
            intercomConfigured={intercomConfigured}
            locale={locale}
            workspaceId={workspaceId}
          />
          
          <a href={`/workspaces/${workspaceId}/settings?tab=user`} className="ws-nav-link ws-logout-btn mt-1">
            {tNav("settings")} (User)
          </a>

          <form action={logoutAction} className="mt-1">
            <button type="submit" className="ws-nav-link ws-logout-btn">{tCommon("logout")}</button>
          </form>
        </div>
      </aside>

      <main className="ws-main">
        <WorkspaceAddMenu
          workspaceId={workspaceId}
          featureFlags={featureFlags}
          role={membership?.role ?? null}
          invitePolicy={invitePolicy}
          meetingRecorderEnabled={meetingRecorderEnabled}
          isDemo={isDemo}
        />
        <div className="ws-main-content">
          {isDemo && <DemoBanner />}
          {/* Keep retries of the streamed route on a separate fiber. An unkeyed
              fragment can be flattened into the already hydrated host div. */}
          <Fragment key="route">{children}</Fragment>
        </div>
      </main>

      <WorkspaceChatRail
        readOnly={isDemo}
        workspaceId={workspaceId}
        conversations={conversationSummaries}
        historyLimited={!conversationsResult.complete}
        companyQuestions={dailyQuestions.map((question) => ({
          id: question.id,
          questionText: question.questionText,
          confidence: question.confidence,
          priority: question.priority,
          relatedConversationId: question.relatedConversationId,
          createdAt: question.createdAt.toISOString(),
        }))}
        aiWorkspaceState={aiWorkspaceState}
      />
      {isDemo && (
        <DemoTour workspaceId={workspaceId} />
      )}
      {showSelfServeOnboarding && (
        <Suspense fallback={null}>
          <OnboardingTourAfterKnowledge
            workFirst={Boolean(memberHome && !showPlatformAdmin)}
            workspaceId={workspaceId}
            tourKey={SELF_SERVE_WORKSPACE_TOUR_KEY}
            tourVersion={SELF_SERVE_WORKSPACE_TOUR_VERSION}
            initialCompletedAt={onboardingState?.completedAt?.toISOString() ?? null}
            knowledge={hasWorkspaceInitialKnowledge(actor, workspaceId).catch(() => false)}
            featureFlags={featureFlags}
            capabilities={capabilities}
            googleDrivePicker={googleDrivePicker}
            aiWorkspaceState={aiWorkspaceState}
            connectorUrl={connectorUrl}
            origin={origin}
          />
        </Suspense>
      )}
      {!isDemo && productFeedbackTarget && (
        <ProductFeedbackWidget locale={locale} workspaceId={workspaceId} />
      )}
    </div>
  );
}
import { getWorkspaceMcpInstallUrl } from "@corgtex/domain";
