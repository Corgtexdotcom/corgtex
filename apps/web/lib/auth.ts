import { cookies } from "next/headers";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { clearSession, isGlobalOperator, resolveAgentActorFromBearer, resolveControlPlaneAgentFromBearer, resolveSessionActor } from "@corgtex/domain";
import { env, isDatabaseUnavailableError, sessionCookieName } from "@corgtex/shared";
import type { AppActor } from "@corgtex/shared";
import { beginAuthorizationContext, setSupportAuthorizationActor } from "@corgtex/shared";
import { AppError } from "@corgtex/domain";
import { getWorkspaceSupportGrant, requireWorkspaceMembership } from "@corgtex/domain";
import { isWorkspaceAuthorizedProviderRoute, requireSupportRequestAccess, workspaceIdFromPath } from "./support-request-access";
import { requireAgentRouteCapability } from "./agent-route-capabilities";

const SESSION_UNAVAILABLE_REDIRECT = "/login?error=session-unavailable";
const SESSION_RESOLUTION_TIMEOUT_MS = 15_000;
const WORKSPACE_ACCESS_DENIAL_CODES = new Set([
  "NOT_A_MEMBER",
  "WORKSPACE_SCOPE_MISMATCH",
  "FORBIDDEN",
  "SUPPORT_CONTENT_RESTRICTED",
  "SUPPORT_AUTHORIZATION_REVOKED",
  "AGENT_WORKSPACE_SCOPE_REQUIRED",
]);

function sessionUnavailableError() {
  return new AppError(503, "SESSION_UNAVAILABLE", "Session is temporarily unavailable. Try again.");
}

function isSessionUnavailableError(error: unknown) {
  return isDatabaseUnavailableError(error) || (error instanceof AppError && error.code === "SESSION_UNAVAILABLE");
}

function rethrowIfSessionUnavailable(error: unknown) {
  if (isSessionUnavailableError(error)) {
    throw sessionUnavailableError();
  }
}

function withSessionResolutionTimeout<T>(operation: Promise<T>) {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(sessionUnavailableError());
    }, SESSION_RESOLUTION_TIMEOUT_MS);
  });
  return Promise.race([operation, timeoutPromise]).finally(() => {
    if (timeout) clearTimeout(timeout);
  });
}

function assertAllowedInControlPlaneMode(actor: AppActor) {
  if (env.CONTROL_PLANE_MODE && !isGlobalOperator(actor)) {
    throw new AppError(403, "CONTROL_PLANE_ONLY", "This deployment is restricted to platform operators.");
  }
}

export async function resolveRequestActor(request: NextRequest) {
  beginAuthorizationContext();
  const authorization = request.headers.get("authorization");
  if (authorization?.startsWith("Bearer ")) {
    const bearer = authorization.slice("Bearer ".length).trim();
    let agentActor;
    try {
      agentActor = await withSessionResolutionTimeout(resolveAgentActorFromBearer(bearer));
    } catch (error) {
      rethrowIfSessionUnavailable(error);
      throw error;
    }

    if (agentActor) {
      assertAllowedInControlPlaneMode(agentActor);
      setSupportAuthorizationActor(agentActor);
      await requireSupportRequestAccess(agentActor, request.nextUrl.pathname);
      // ToolLinks checks its feature first, then enforces scope in the domain.
      requireAgentRouteCapability(agentActor, request, { deferToolLinkScope: true });
      return agentActor;
    }
  }

  const token = request.cookies.get(sessionCookieName())?.value;
  if (!token) {
    throw new AppError(401, "UNAUTHENTICATED", "Missing session.");
  }

  let actor;
  try {
    actor = await withSessionResolutionTimeout(resolveSessionActor(token));
  } catch (error) {
    rethrowIfSessionUnavailable(error);
    throw error;
  }

  if (!actor) {
    throw new AppError(401, "UNAUTHENTICATED", "Session expired.");
  }

  assertAllowedInControlPlaneMode(actor);
  setSupportAuthorizationActor(actor);
  if (actor.kind === "user" && actor.user.email === "demo@jnj-demo.corgtex.app" && (!["GET", "HEAD", "OPTIONS"].includes(request.method) || isWorkspaceAuthorizedProviderRoute(request.nextUrl.pathname) || /^\/api\/workspaces\/[^/]+\/(?:intercom-token|onboarding\/google-drive)$/.test(request.nextUrl.pathname))) {
    throw new AppError(403, "DEMO_MODE", "This is a read-only demo environment. Modifications are disabled.");
  }
  await requireSupportRequestAccess(actor, request.nextUrl.pathname);
  return actor;
}

export async function resolveControlPlaneRequestActor(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  if (authorization?.startsWith("Bearer ")) {
    const bearer = authorization.slice("Bearer ".length).trim();
    let agentActor;
    try {
      agentActor = await withSessionResolutionTimeout(resolveControlPlaneAgentFromBearer(bearer));
    } catch (error) {
      rethrowIfSessionUnavailable(error);
      throw error;
    }
    if (agentActor) {
      return agentActor;
    }
  }

  return resolveRequestActor(request);
}

export async function requirePageActor() {
  beginAuthorizationContext();
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName())?.value;
  if (!token) {
    redirect("/login");
  }

  let actor;
  try {
    actor = await withSessionResolutionTimeout(resolveSessionActor(token));
  } catch (error) {
    if (isSessionUnavailableError(error)) {
      redirect(SESSION_UNAVAILABLE_REDIRECT);
    }
    throw error;
  }

  if (!actor) {
    redirect("/login");
  }

  setSupportAuthorizationActor(actor);
  if (env.CONTROL_PLANE_MODE && !isGlobalOperator(actor)) {
    redirect("/login?error=control-plane-only");
  }

  const requestHeaders = await headers();
  const pathname = requestHeaders.get("x-corgtex-pathname") ?? "";
  if (actor.kind === "user" && actor.user.email === "demo@jnj-demo.corgtex.app" && (requestHeaders.has("next-action") || pathname.startsWith("/api/") || /^\/(?:en\/|es\/)?oauth\/authorize$/.test(pathname))) {
    throw new AppError(403, "DEMO_MODE", "This is a read-only demo environment. Modifications are disabled.");
  }
  const workspaceId = workspaceIdFromPath(pathname);
  if (!pathname) throw new AppError(403, "AUTHORIZATION_CONTEXT_REQUIRED", "Page authorization context is unavailable.");
  if (actor.kind === "user") {
    const supportPath = /^\/(?:en\/|es\/)?support(?:\/[^/]+)?\/?$/.test(pathname);
    if (supportPath) {
      if (requestHeaders.has("next-action")) throw new AppError(403, "SUPPORT_ACCESS_RESTRICTED", "This action is unavailable on the support setup page.");
      return actor;
    }
    if (isWorkspaceAuthorizedProviderRoute(pathname) && !requestHeaders.has("next-action")) return actor;
    // Consent enumerates only explicit memberships; issuance rechecks the selected workspace.
    if (/^\/(?:api\/|en\/|es\/)?oauth\/authorize$/.test(pathname) && !requestHeaders.has("next-action")) return actor;
    const grant = workspaceId ? await getWorkspaceSupportGrant(actor, workspaceId) : null;
    if (grant && (!grant.isActive || grant.role === "SETUP")) {
      if (requestHeaders.has("next-action")) throw new AppError(403, "SUPPORT_CONTENT_RESTRICTED", "Content access is restricted.");
      redirect(grant.isActive ? `/support/${workspaceId}` : "/support");
    }
  }

  if (workspaceId) {
    try {
      await requireWorkspaceMembership({ actor, workspaceId });
    } catch (error) {
      // Page reads must not reveal whether an inaccessible workspace exists.
      // Keep action/API semantics and unexpected service failures unchanged.
      if (!requestHeaders.has("next-action")
        && /^\/(?:en\/|es\/)?workspaces\//.test(pathname)
        && error instanceof AppError
        && error.status === 403
        && WORKSPACE_ACCESS_DENIAL_CODES.has(error.code)) {
        notFound();
      }
      throw error;
    }
  }

  return actor;
}

// Browsers enforce __Host- requirements on expiration as well as creation.
export function sessionCookieAttributes() {
  return {
    name: sessionCookieName(),
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
  };
}

export async function setSessionCookie(token: string, expiresAt: Date) {
  const cookieStore = await cookies();
  cookieStore.set({ ...sessionCookieAttributes(), value: token, expires: expiresAt });
}

export async function logoutAction() {
  "use server";

  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName())?.value;
  if (token) {
    await clearSession(token);
  }
  cookieStore.delete(sessionCookieAttributes());
  redirect("/login");
}
