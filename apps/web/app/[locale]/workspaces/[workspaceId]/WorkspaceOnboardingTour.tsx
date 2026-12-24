"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { driver } from "driver.js";
import "driver.js/dist/driver.css";
import "../../../demo-tour-theme.css";
import { Dialog } from "@/lib/components/Dialog";
import type { AiWorkspaceLaunchState } from "@/lib/ai-workspace-launch";
import { OnboardingAiWorkspaceSetup } from "./OnboardingAiWorkspaceSetup";
import { SourceIntakePanel } from "./SourceIntakePanel";
import { workspaceRouteMatches, workspaceStepUrl } from "./onboarding-tour-routing";
import { saveTourCompletion } from "./onboarding-tour-save";
import { listenForTourRestart } from "./onboarding-tour-restart";
import { onTourHighlightStarted } from "./tour-accessibility";

interface TourStep {
  href: string;
  element?: string;
  popover: {
    title: string;
    description: string;
    side?: "top" | "bottom" | "left" | "right";
    align?: "start" | "center" | "end";
  };
}

type SetupMode = "welcome" | "setup" | "setupReturn" | null;

function currentUrl() {
  return `${window.location.pathname}${window.location.search}`;
}

function parseApiError(value: unknown, fallback: string) {
  if (value && typeof value === "object" && "error" in value) {
    const error = (value as { error?: unknown }).error;
    if (error && typeof error === "object" && "message" in error) {
      const message = (error as { message?: unknown }).message;
      if (typeof message === "string" && message.trim()) return message;
    }
  }
  return fallback;
}

export function WorkspaceOnboardingTour({
  workFirst,
  workspaceId,
  tourKey,
  tourVersion,
  initialCompletedAt,
  hasInitialKnowledge,
  featureFlags,
  capabilities,
  googleDrivePicker,
  aiWorkspaceState,
  connectorUrl,
  origin,
}: {
  workFirst?: boolean;
  workspaceId: string;
  tourKey: string;
  tourVersion: string;
  initialCompletedAt: string | null;
  hasInitialKnowledge: boolean;
  aiWorkspaceState: AiWorkspaceLaunchState;
  connectorUrl: string;
  origin: string;
  featureFlags?: Record<string, boolean>;
  capabilities?: {
    canManageAgentGovernance?: boolean;
  };
  googleDrivePicker?: {
    clientId: string | null;
    developerKey: string | null;
    appId: string | null;
    hasDocumentScope: boolean;
    initialSelectedIds: string[];
  };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const t = useTranslations("onboarding.tour");
  const locale = useLocale();
  const savingRef = useRef(false);
  const [retryTour, setRetryTour] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(false);
  const driverRef = useRef<ReturnType<typeof driver> | null>(null);
  const targetStepIndexRef = useRef<number | null>(null);
  const autoStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const completedRef = useRef(Boolean(initialCompletedAt));
  const hasContextRef = useRef(hasInitialKnowledge);
  const [completed, setCompleted] = useState(Boolean(initialCompletedAt));
  const [hasContext, setHasContext] = useState(hasInitialKnowledge);
  const [setupMode, setSetupMode] = useState<SetupMode>(null);
  const [setupMessage, setSetupMessage] = useState<string | null>(null);
  const [transcriptSourceSaving, setTranscriptSourceSaving] = useState(false);
  const [transcriptSourceError, setTranscriptSourceError] = useState<string | null>(null);
  const isMapRoute = Boolean(pathname?.includes(`/workspaces/${workspaceId}/maps`));
  const routeKey = `${pathname ?? ""}?${searchParams?.toString() ?? ""}`;
  const onboardingRequested = searchParams?.get("onboarding") === "setup";
  const openGoogleDrivePicker = searchParams?.get("googleDrivePicker") === "1";
  const goalsTourEnabled = Boolean(featureFlags?.GOALS);
  const contextMapsTourEnabled = Boolean(featureFlags?.CONTEXT_MAPS);
  const agentGovernanceTourEnabled = Boolean(featureFlags?.AGENT_GOVERNANCE && capabilities?.canManageAgentGovernance);
  const transcriptImportPath = featureFlags?.TOOL_LINKS
    ? "/tools?type=TOOL&q=meeting%20transcripts"
    : "/settings?tab=general";

  const tourSteps: TourStep[] = useMemo(() => {
    const steps: TourStep[] = [
      {
        href: "/",
        popover: {
          title: t("welcomeTitle"),
          description: t("welcomeDescription"),
        },
      },
      {
        href: "/",
        element: ".ws-main-content",
        popover: {
          title: t("homeTitle"),
          description: t("homeDescription"),
          side: "top",
        },
      },
      {
        href: "/circles",
        element: ".ws-main-content",
        popover: {
          title: t("circlesTitle"),
          description: t("circlesDescription"),
          side: "top",
        },
      },
      {
        href: "/tensions",
        element: ".ws-main-content",
        popover: {
          title: t("tensionsTitle"),
          description: t("tensionsDescription"),
          side: "top",
        },
      },
      {
        href: "/actions",
        element: ".ws-main-content",
        popover: {
          title: t("actionsTitle"),
          description: t("actionsDescription"),
          side: "top",
        },
      },
      {
        href: "/meetings",
        element: ".ws-main-content",
        popover: {
          title: t("meetingsTitle"),
          description: t("meetingsDescription"),
          side: "top",
        },
      },
      {
        href: "/proposals",
        element: ".ws-main-content",
        popover: {
          title: t("proposalsTitle"),
          description: t("proposalsDescription"),
          side: "top",
        },
      },
    ];

    if (goalsTourEnabled) {
      steps.push({
        href: "/goals",
        element: ".ws-main-content",
        popover: {
          title: t("goalsTitle"),
          description: t("goalsDescription"),
          side: "top",
        },
      });
    }

    if (contextMapsTourEnabled) {
      steps.push({
        href: "/maps",
        element: ".ws-main-content",
        popover: {
          title: t("mapsTitle"),
          description: t("mapsDescription"),
          side: "top",
        },
      });
    }

    if (agentGovernanceTourEnabled) {
      steps.push({
        href: "/agents",
        element: ".ws-main-content",
        popover: {
          title: t("agentGovernanceTitle"),
          description: t("agentGovernanceDescription"),
          side: "top",
        },
      });
    }

    steps.push(
      {
        href: transcriptImportPath,
        element: ".ws-main-content",
        popover: {
          title: t("integrationsTitle"),
          description: t("integrationsDescription"),
          side: "top",
        },
      },
      {
        href: "/",
        element: ".ws-assistant-launch",
        popover: {
          title: t("assistantTitle"),
          description: t("assistantDescription"),
          side: "top",
        },
      },
    );

    return steps;
  }, [t, goalsTourEnabled, contextMapsTourEnabled, agentGovernanceTourEnabled, transcriptImportPath]);

  const complete = useCallback(async (intent: "work" | "tour") => {
    if (savingRef.current) return;
    savingRef.current = true;
    setStarting(true);
    setStartError(false);
    const saved = await saveTourCompletion(workspaceId, tourKey, tourVersion);
    if (saved) {
      completedRef.current = true;
      setCompleted(true);
      if (intent === "work") {
        window.location.assign(`/${locale}/workspaces/${encodeURIComponent(workspaceId)}/today?start=welcome`);
        return;
      }
      setRetryTour(false);
      if (!hasContextRef.current) setSetupMode("setupReturn");
    } else if (intent === "work") {
      setStartError(true);
    } else {
      setRetryTour(true);
    }
    savingRef.current = false;
    setStarting(false);
  }, [locale, tourKey, tourVersion, workspaceId]);

  const startTour = useCallback(() => {
    setSetupMode(null);
    setSetupMessage(null);
    const homePath = workspaceStepUrl(workspaceId, "/");
    if (!workspaceRouteMatches(currentUrl(), homePath)) {
      targetStepIndexRef.current = 0;
      router.push(homePath);
      return;
    }
    driverRef.current?.drive(0);
  }, [router, workspaceId]);

  const finishTour = useCallback((driverObj: ReturnType<typeof driver>) => {
    driverObj.destroy();
    void complete("tour");
  }, [complete]);

  const initDriver = useCallback(() => {
    const driverObj = driver({
      showProgress: true,
      animate: true,
      allowClose: false,
      onHighlightStarted: onTourHighlightStarted,
      steps: tourSteps.map((step, index) => ({
        element: step.element,
        popover: {
          ...step.popover,
          onNextClick: () => {
            const nextStep = tourSteps[index + 1];
            if (!nextStep) {
              finishTour(driverObj);
              return;
            }

            const expectedUrl = workspaceStepUrl(workspaceId, nextStep.href);
            if (!workspaceRouteMatches(currentUrl(), expectedUrl)) {
              targetStepIndexRef.current = index + 1;
              router.push(expectedUrl);
              driverObj.destroy();
            } else {
              driverObj.moveNext();
            }
          },
          onPrevClick: () => {
            const prevStep = tourSteps[index - 1];
            if (!prevStep) return;

            const expectedUrl = workspaceStepUrl(workspaceId, prevStep.href);
            if (!workspaceRouteMatches(currentUrl(), expectedUrl)) {
              targetStepIndexRef.current = index - 1;
              router.push(expectedUrl);
              driverObj.destroy();
            } else {
              driverObj.movePrevious();
            }
          },
        },
      })),
    });

    return driverObj;
  }, [finishTour, router, tourSteps, workspaceId]);

  const restartTour = useCallback(() => {
    setSetupMode(null);
    const homePath = workspaceStepUrl(workspaceId, "/");
    if (!workspaceRouteMatches(currentUrl(), homePath)) {
      targetStepIndexRef.current = 0;
      router.push(homePath);
      return;
    }
    driverRef.current?.drive(0);
  }, [router, workspaceId]);

  const openTranscriptImport = useCallback(async () => {
    setTranscriptSourceSaving(true);
    setTranscriptSourceError(null);
    try {
      const response = await fetch(`/api/workspaces/${workspaceId}/onboarding/meeting-transcript-sources`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(parseApiError(data, t("transcriptSourcesErrorSave")));
      }
      setSetupMessage(t("transcriptSourcesInitialized"));
      setSetupMode(null);
      router.push(workspaceStepUrl(workspaceId, transcriptImportPath));
    } catch (error) {
      setTranscriptSourceError(error instanceof Error ? error.message : t("transcriptSourcesErrorSave"));
    } finally {
      setTranscriptSourceSaving(false);
    }
  }, [router, t, transcriptImportPath, workspaceId]);

  const handleUploaded = useCallback((count: number) => {
    hasContextRef.current = true;
    setHasContext(true);
    setSetupMessage(t("uploadComplete", { count }));
  }, [t]);

  const handleDriveSynced = useCallback((count: number) => {
    hasContextRef.current = true;
    setHasContext(true);
    setSetupMessage(t("drivePickerComplete", { count }));
    router.refresh();
  }, [router, t]);

  const handleSetupClose = useCallback(() => {
    if (!setupMode || starting) return;

    if (setupMode === "setup") {
      startTour();
      return;
    }

    setSetupMode(null);
    router.refresh();
  }, [router, setupMode, startTour, starting]);

  useEffect(() => {
    completedRef.current = completed;
  }, [completed]);

  useEffect(() => {
    hasContextRef.current = hasContext;
  }, [hasContext]);

  useEffect(() => {
    driverRef.current = initDriver();

    const restart = listenForTourRestart(workspaceId, restartTour);
    if (!restart.replayed && !completedRef.current && !isMapRoute && targetStepIndexRef.current === null) {
      if (onboardingRequested || !hasContextRef.current) {
        setSetupMode((current) => current ?? "setup");
      } else if (workFirst) {
        setSetupMode("welcome");
      } else {
        autoStartTimerRef.current = setTimeout(() => {
          autoStartTimerRef.current = null;
          if (targetStepIndexRef.current === null) {
            driverRef.current?.drive(0);
          }
        }, 1000);
      }
    }

    return () => {
      restart.unsubscribe();
      if (autoStartTimerRef.current !== null) {
        clearTimeout(autoStartTimerRef.current);
        autoStartTimerRef.current = null;
      }
      if (targetStepIndexRef.current === null) {
        driverRef.current?.destroy();
      }
    };
  }, [initDriver, isMapRoute, onboardingRequested, restartTour, workFirst, workspaceId]);

  useEffect(() => {
    const targetIndex = targetStepIndexRef.current;
    if (targetIndex === null) return;
    const target = tourSteps[targetIndex];
    if (!target) return;
    const expectedUrl = workspaceStepUrl(workspaceId, target.href);
    if (!workspaceRouteMatches(currentUrl(), expectedUrl)) return;

    const timer = setTimeout(() => {
      if (targetStepIndexRef.current !== targetIndex || !workspaceRouteMatches(currentUrl(), expectedUrl)) return;
      targetStepIndexRef.current = null;
      driverRef.current = initDriver();
      driverRef.current.drive(targetIndex);
    }, 500);
    return () => clearTimeout(timer);
  }, [routeKey, initDriver, tourSteps, workspaceId]);

  if (retryTour) {
    const dismiss = () => { if (!starting) setRetryTour(false); };
    return (
      <Dialog open onClose={dismiss} title={t("saveTitle")}>
        <div className="stack">
          <p role="alert">{t("saveError")}</p>
          <div className="actions-inline">
            <button type="button" disabled={starting} onClick={() => void complete("tour")}>
              {t(starting ? "savePending" : "saveRetry")}
            </button>
            <button type="button" className="secondary" disabled={starting} onClick={dismiss}>
              {t("saveLater")}
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  if (setupMode === "welcome") {
    return (
      <Dialog open title={t("welcomeTitle")} onClose={() => { if (!starting) setSetupMode(null); }}>
        <div className="stack">
          <p>{t("welcomeWork")}</p>
          <div className="actions-inline">
            <div data-work-first>
              <button type="button" onClick={() => void complete("work")} disabled={starting}>
                {t(starting ? "workWait" : "openWork")}
              </button>
            </div>
            <button type="button" className="secondary" disabled={starting} onClick={startTour}>
              {t("setupSkipTour")}
            </button>
          </div>
          {startError && <p role="alert" className="form-message form-message-error">{t("workError")}</p>}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={setupMode !== null}
      onClose={handleSetupClose}
      title={setupMode === "setupReturn" ? t("setupReturnTitle") : t("setupTitle")}
    >
      <div className="onboarding-setup stack">
        {workFirst && !openGoogleDrivePicker && (
          <section className="onboarding-setup-panel stack" data-work-first>
            <h3>{t("workTitle")}</h3>
            <p className="nr-item-meta">{t("workDescription")}</p>
            <div><button type="button" onClick={() => void complete("work")} disabled={starting}>
              {t(starting ? "workWait" : "workStart")}
            </button></div>
            {startError && <p role="alert" className="form-message form-message-error">{t("workError")}</p>}
          </section>
        )}
        <p className="demo-tour-briefing-copy">
          {setupMode === "setupReturn" ? t("setupReturnDescription") : t("setupDescription")}
        </p>

        {setupMessage && <p className="form-message form-message-success">{setupMessage}</p>}

        <div className="onboarding-setup-grid" inert={starting}>
          <SourceIntakePanel
            workspaceId={workspaceId}
            uploadDefaultSource="onboarding-upload"
            uploadDoneLabel={t("setupContinueTour")}
            googleDrivePicker={googleDrivePicker}
            googleDriveConnectHref={`/api/integrations/google/connect?workspaceId=${workspaceId}&intent=documents&returnTo=${encodeURIComponent(`/workspaces/${workspaceId}?onboarding=setup&googleDrivePicker=1`)}`}
            openGoogleDrivePicker={openGoogleDrivePicker}
            onUploaded={handleUploaded}
            onDone={startTour}
            onDriveSynced={handleDriveSynced}
          />

          <OnboardingAiWorkspaceSetup
            workspaceId={workspaceId}
            initialState={aiWorkspaceState}
            connectorUrl={connectorUrl}
            origin={origin}
          />

          <section className="onboarding-setup-panel stack">
            <div>
              <h3>{t("transcriptSourcesTitle")}</h3>
              <p className="nr-item-meta">{t("transcriptSourcesDescription")}</p>
            </div>
            <div className="stack" style={{ gap: 10 }}>
              {transcriptSourceError && <p className="form-message form-message-error">{transcriptSourceError}</p>}
              <div className="actions-inline" style={{ gap: 8 }}>
                <span className="tag">Read.ai</span>
                <span className="tag">Fathom</span>
                <span className="tag">Fireflies</span>
                <span className="tag">{t("transcriptSourcesUploadTag")}</span>
              </div>
              <p className="nr-item-meta">{t("transcriptSourcesReady")}</p>
              <div className="actions-inline">
                <button type="button" className="secondary small" disabled={transcriptSourceSaving} onClick={openTranscriptImport}>
                  {transcriptSourceSaving ? t("transcriptSourcesSaving") : t("transcriptSourcesAction")}
                </button>
                <a className="link-button secondary" href={workspaceStepUrl(workspaceId, transcriptImportPath)}>
                  {t("transcriptSourcesDetailsAction")}
                </a>
              </div>
            </div>
          </section>
        </div>

        <div className="demo-tour-briefing-actions onboarding-setup-actions" inert={starting}>
          <button type="button" className="secondary" onClick={startTour}>
            {t("setupSkipTour")}
          </button>
          {hasContext && (
            <button type="button" onClick={startTour}>
              {t("setupContinueTour")}
            </button>
          )}
          {setupMode === "setupReturn" && !hasContext && (
            <button type="button" className="ghost" onClick={handleSetupClose}>
              {t("setupLater")}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
