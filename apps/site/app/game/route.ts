import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (request.headers.get("host") === "www.corgtex.com") {
    return Response.redirect("https://corgtex.com/game" + new URL(request.url).search, 308);
  }
  const shell = await readFile(join(process.cwd(), "lib", "game", "shell.html"), "utf8");
  return new Response(shell, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Language": "en",
      "Cache-Control": "public, max-age=0, must-revalidate",
      "Content-Security-Policy": "default-src 'self'; base-uri 'none'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; object-src 'none'",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
