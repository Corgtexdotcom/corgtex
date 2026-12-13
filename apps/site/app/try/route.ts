import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const dynamic = "force-dynamic";

// This route has no application session. The artifact already pins the hashes of
// its inline script and stylesheet. Further isolate the hosted copy from site
// storage while permitting the exercise's print dialog.
const headers = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "sandbox allow-scripts allow-modals; frame-ancestors 'none'; connect-src 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
};

export async function GET(request: Request) {
  if (process.env.CORGTEX_TRY !== "1") return new Response(null, { status: 404, headers });

  const download = new URL(request.url).searchParams.get("download") === "1";
  const file = await readFile(join(process.cwd(), ".generated", "Try-Corgtex.html"), "utf8").catch(() => null);
  if (!file) return new Response("The offline exercise is unavailable.", { status: 503, headers });

  return new Response(file, {
    headers: {
      ...headers,
      "Content-Language": "en",
      "Content-Type": "text/html; charset=utf-8",
      ...(download && { "Content-Disposition": 'attachment; filename="Try-Corgtex.html"' }),
    },
  });
}
