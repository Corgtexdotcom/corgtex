import { NextResponse } from "next/server";
import { AppError } from "@corgtex/domain";
import { withWorkspaceRoute } from "@/lib/route-handler";
import { dayPages, readMemberDay } from "@/lib/member-day";

export const dynamic = "force-dynamic";

export const GET = withWorkspaceRoute(async (req, { actor, workspaceId }) => {
  const query = req.nextUrl.searchParams;
  const view = query.get("view");
  if (view !== "today" && view !== "team") throw new AppError(400, "INVALID_INPUT", "Choose a view.");
  const pages = dayPages(query.get("page"), query.get("work"), view === "today" ? {
    trips: query.get("trips"), requests: query.get("requests"), stops: query.get("stops"), stock: query.get("stock"),
    votes: query.get("votes"), consents: query.get("consents"), confirmed: query.get("confirmed"),
    untracked: query.get("untracked"), followup: query.get("followup"), reviews: query.get("reviews"),
  } : undefined);
  const { now, revision } = await readMemberDay(actor, workspaceId, view, pages);
  return NextResponse.json({ now, revision }, { headers: { "Cache-Control": "private, no-store" } });
});
