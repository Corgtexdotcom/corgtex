import { blobStore, memoryStore } from "./persistence.mjs";
import { league, Rejection } from "./league.mjs";
import { randomBytes } from "node:crypto";

// Public resource identifiers only. This identity can access only the league
// container for game data. No connection strings, storage keys or credentials
// are embedded in the image or forwarded to the browser.
const saveURL = "https://corgtexssyfi4c2fhwqzh2.blob.core.windows.net/common-seas/league-v1.json.gz";
const siteIdentity = "70269295-2292-44f4-9e1a-28340f1da680";
let access,
  expires = 0,
  acquiring;
async function storageToken() {
  if (Date.now() < expires) return access;
  const url = new URL(process.env.IDENTITY_ENDPOINT);
  url.search = new URLSearchParams({
    resource: "https://storage.azure.com/",
    "api-version": "2019-08-01",
    client_id: siteIdentity,
  });
  const reply = await fetch(url, {
    headers: { "X-IDENTITY-HEADER": process.env.IDENTITY_HEADER },
    signal: AbortSignal.timeout(4000),
    cache: "no-store",
    redirect: "error",
  });
  if (!reply.ok) throw Error("No save identity");
  const token = await reply.json();
  if (!token.access_token) throw Error("No save token");
  access = token.access_token;
  expires = Math.min(Date.now() + 3000000, Number(token.expires_on) * 1000 - 120000);
  return access;
}
function authorize() {
  return (acquiring ??= storageToken().finally(() => {
    acquiring = undefined;
  }));
}
const local = !process.env.CONTAINER_APP_NAME && process.env.COMMON_SEAS_LOCAL === "1";
const hosted = process.env.CONTAINER_APP_NAME === "ca-corgtex-site-prod";
const play = local ? league(memoryStore()) : hosted ? league(blobStore(saveURL, authorize)) : null;
const limits = new Map();
function checkLimit(key, limit) {
  const now = Date.now();
  if (limits.size >= 5000) {
    for (const [k, b] of limits) if (b.until <= now) limits.delete(k);
    if (limits.size >= 5000 && !limits.has(key))
      throw new Rejection(429, "The harbour is busy. Please try again soon.");
  }
  let bucket = limits.get(key);
  if (!bucket || bucket.until <= now) {
    bucket = { count: 0, until: now + 60000 };
    limits.set(key, bucket);
  }
  if (++bucket.count > limit) throw new Rejection(429, "Slow down a moment. Try again in a minute.");
}
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  Vary: "Cookie",
};
const json = (value, status = 200) => Response.json(value, { status, headers });

async function readBody(req) {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
    throw new Rejection(415, "Send JSON.");
  const reader = req.body?.getReader();
  if (!reader) throw new Rejection(400, "Expected a message.");
  let bytes = 0;
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 4096) {
      await reader.cancel();
      throw new Rejection(413, "This message is too long.");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Rejection(400, "Invalid message.");
  }
}

export async function handleGame(req, operation) {
  let practiceAvailable = false;
  try {
    const read = operation === "state";
    if (!["state", "action", "advice", "backup", "recover"].includes(operation))
      return json({ error: "Unknown route." }, 404);
    if (req.method !== (read ? "GET" : "POST")) return json({ error: "Wrong method." }, 405);
    const host = req.headers.get("host");
    const dev = local && /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host);
    const origin = dev ? "http://" + host : "https://corgtex.com";
    if (
      (!dev && host !== "corgtex.com") ||
      (!read && req.headers.get("origin") !== origin) ||
      req.headers.get("sec-fetch-site") === "cross-site"
    )
      return json({ error: "Use the game page." }, 403);

    // Container Apps appends the connected client to X-Forwarded-For.
    const ip = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim().slice(0, 80) || "local";
    checkLimit("requests:" + ip, 360);
    const cookie = dev ? "seas-local" : "__Host-seas";
    const prior = (req.headers.get("cookie") ?? "")
      .split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(cookie + "="))
      ?.slice(cookie.length + 1);
    const known = /^[A-Za-z0-9_-]{43}$/.test(prior || "");
    practiceAvailable = read && !known;
    if (!play) return json({ error: "The live league is unavailable.", practiceAvailable }, 503);
    if (!known && !read) return json({ error: "Enable cookies and reload the league." }, 401);
    const session = known ? prior : randomBytes(32).toString("base64url");
    const body = read ? undefined : await readBody(req);
    if (!read) checkLimit("player:" + session, 60);
    if (body?.action?.type === "found" || operation === "recover") checkLimit("join:" + ip, 12);
    const result = await play(session, operation, body);
    const response = json(result);
    if (!known)
      response.headers.set(
        "Set-Cookie",
        cookie +
          "=" +
          session +
          "; Path=/; HttpOnly; SameSite=Lax; Max-Age=7776000" +
          (dev ? "" : "; Secure"),
      );
    return response;
  } catch (e) {
    if (e instanceof Rejection) return json({ error: e.message }, e.status);
    return json(
      { error: "The league could not confirm the save. Retry from your company.", practiceAvailable },
      503,
    );
  }
}
