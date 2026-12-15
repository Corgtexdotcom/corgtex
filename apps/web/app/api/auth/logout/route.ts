import { NextRequest, NextResponse } from "next/server";
import { clearSession } from "@corgtex/domain";
import { sessionCookieAttributes } from "@/lib/session-cookie";
import { handleRouteError } from "@/lib/http";

export async function POST(request: NextRequest) {
  try {
    const cookie = sessionCookieAttributes();
    const token = request.cookies.get(cookie.name)?.value;
    if (token) {
      await clearSession(token);
    }

    const response = NextResponse.json({ ok: true });
    response.cookies.delete(cookie);
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
