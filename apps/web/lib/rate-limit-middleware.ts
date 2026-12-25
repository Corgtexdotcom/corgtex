import { isIP } from "node:net";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { checkRateLimit, RATE_LIMITS } from "@corgtex/shared";

export async function rateLimitWebhookIngest(request: NextRequest, workspaceId: string): Promise<NextResponse | null> {
  const key = `ws:${workspaceId}:webhook-ingest`;
  const result = await checkRateLimit(key, RATE_LIMITS.WEBHOOK_INGEST_PER_WORKSPACE);

  if (!result.allowed) {
    return NextResponse.json(
      { error: "Webhook ingestion rate limit exceeded" },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil((result.resetAtMs - Date.now()) / 1000)),
        },
      },
    );
  }

  return null;
}

export async function rateLimitAuth(request: NextRequest): Promise<NextResponse | null> {
  const key = `ip:${clientIp(request)}:auth`;
  const result = await checkRateLimit(key, RATE_LIMITS.AUTH_PER_IP);

  if (!result.allowed) {
    // An unavailable shared limiter still blocks sign-in. Distinguish an
    // infrastructure failure from genuine quota exhaustion for monitoring.
    return NextResponse.json(
      { error: result.backendUnavailable ? "Authentication is temporarily unavailable" : "Too many authentication attempts" },
      {
        status: result.backendUnavailable ? 503 : 429,
        headers: {
          "Retry-After": String(Math.max(1, Math.ceil((result.resetAtMs - Date.now()) / 1000))),
        },
      },
    );
  }

  return null;
}

export async function rateLimitPasswordReset(request: NextRequest, email: string): Promise<NextResponse | null> {
  const ip = clientIp(request);

  const ipResult = await checkRateLimit(`ip:${ip}:password-reset`, RATE_LIMITS.PASSWORD_RESET_PER_IP);
  if (!ipResult.allowed) {
    return NextResponse.json(
      { error: "Too many password reset requests" },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil((ipResult.resetAtMs - Date.now()) / 1000)),
        },
      },
    );
  }

  const emailResult = await checkRateLimit(`email:${email}:password-reset`, RATE_LIMITS.PASSWORD_RESET_PER_EMAIL);
  if (!emailResult.allowed) {
    return NextResponse.json(
      { error: "Too many password reset requests" },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil((emailResult.resetAtMs - Date.now()) / 1000)),
        },
      },
    );
  }

  return null;
}

function clientIp(request: NextRequest): string {
  // The shared Selfserve app has direct Azure Container Apps HTTP ingress.
  // Azure appends its observed peer to X-Forwarded-For; preceding values are
  // not authenticated by that ingress. Keep an unknown address conservative.
  if (process.env.CONTAINER_APP_NAME === "ca-corgtex-ss-prod-web") {
    const peer = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
    return peer && isIP(peer) ? peer : "unknown";
  }

  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.headers.get("x-real-ip") ??
    "unknown"
  );
}
