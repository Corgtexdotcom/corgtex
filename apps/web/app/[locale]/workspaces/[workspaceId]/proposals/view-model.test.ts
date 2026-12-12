import { describe, expect, it } from "vitest";
import { parseReviewListQuery, reviewListQuery } from "@/lib/review-list-navigation";
import { proposalWindow, resolveProposalStatusSearch } from "./view-model";

describe("proposals view model", () => {
  it("preserves the selected page and statuses in detail navigation and bounds each Kanban column independently", () => {
    const search = { status: ["OPEN", "ARCHIVED"], view: "table", page: "3" };
    const saved = parseReviewListQuery(reviewListQuery(search, "proposals"), "proposals").search;
    const { statusFilters } = resolveProposalStatusSearch(saved.status);
    expect(proposalWindow("table", statusFilters, saved.page)).toEqual({
      take: 25, skip: 50, board: { statuses: ["OPEN", "ARCHIVED"] },
    });
    expect(proposalWindow("list", ["OPEN"], "-7").skip).toBe(0);
    expect(proposalWindow("kanban", ["OPEN"], saved.page)).toEqual({
      take: 40, skip: 0, board: { columnLimit: 10 },
    });
  });

  it("defaults list and table status filters to open", () => {
    expect(resolveProposalStatusSearch(undefined)).toEqual({
      statusFilters: ["OPEN"],
      statusQuery: ["OPEN"],
    });
    expect(resolveProposalStatusSearch("INVALID")).toEqual({
      statusFilters: ["OPEN"],
      statusQuery: ["OPEN"],
    });
  });

  it("preserves explicit all status selection", () => {
    expect(resolveProposalStatusSearch("ALL")).toEqual({
      statusFilters: [],
      statusQuery: "ALL",
    });
    expect(resolveProposalStatusSearch(["DRAFT", "OPEN", "RESOLVED", "ARCHIVED"])).toEqual({
      statusFilters: [],
      statusQuery: "ALL",
    });
  });

  it("allows kanban callers to keep a no-status all-columns state", () => {
    expect(resolveProposalStatusSearch(undefined, null)).toEqual({
      statusFilters: [],
      statusQuery: undefined,
    });
  });
});
