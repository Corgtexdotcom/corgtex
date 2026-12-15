import { sessionCookieName } from "@corgtex/shared";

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
