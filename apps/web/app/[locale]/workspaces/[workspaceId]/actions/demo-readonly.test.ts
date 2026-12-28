import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import messages from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  workspace: vi.fn(),
  membership: vi.fn(),
  members: vi.fn(),
  action: vi.fn(),
  actions: vi.fn(),
  actionCounts: vi.fn(),
  actionsWithCounts: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requirePageActor: async () => ({ kind: "user", user: { id: "synthetic-user", email: "synthetic@example.test" } }),
}));
vi.mock("@corgtex/shared", () => ({
  prisma: {
    workspace: { findUnique: mocks.workspace },
    workItemEvidence: { findMany: async () => [] },
  },
}));
vi.mock("@corgtex/domain", async () => ({
  ...await import("../../../../../../../packages/domain/src/member-roster"),
  AppError: class AppError extends Error { code = "UNKNOWN"; },
  requireWorkspaceMembership: mocks.membership,
  getAction: mocks.action,
  listActions: mocks.actions,
  countActionsByStatus: mocks.actionCounts,
  listActionsWithStatusCounts: mocks.actionsWithCounts,
  listCircles: async () => [],
  listHumanMembers: mocks.members,
  listAdviceRequestWindow: async () => ({ items: [], complete: true, nextCursor: null }),
  listActionChecklistItems: async () => [{ id: "synthetic-check", title: "Review synthetic checklist", completedAt: null }],
  listWorkItemVersions: async () => ({ entityType: "Action", entityId: "synthetic-action", currentVersion: 1, versions: [] }),
  listWorkItemEvidence: async () => [],
  listExternalResourceAttachments: async () => [],
  listDeliberationEntries: async () => [],
  getWorkspaceArchiveRecord: async () => null,
  // This rendering fixture has no archived metadata; authority is exercised by the domain PG suite.
  ArchiveMetadataReadRelease: class { async finish<T>(value: T) { return value; } },
}));
vi.mock("@/lib/deliberation-targets", () => ({
  getDeliberationTargets: async () => ({ options: [], defaultValue: "", actorMemberId: "synthetic-member", actorCircleIds: [] }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/workspaces/synthetic-workspace/actions",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: "actions" | "common" | "workItems") => createTranslator({ locale: "en", messages, namespace }),
  getFormatter: async () => ({ dateTime: () => "Jan 1" }),
}));
vi.mock("@/lib/components/MarkdownEditor", () => ({
  MarkdownEditor: ({ name }: { name: string }) => React.createElement("textarea", { name }),
}));
vi.mock("../actions", () => ({
  actionCompletionAction: vi.fn(), createActionAction: vi.fn(), updateActionAction: vi.fn(), deleteActionAction: vi.fn(),
  publishActionAction: vi.fn(), returnActionToDraftAction: vi.fn(),
  editActionAction: vi.fn(), attachActionExternalResourceAction: vi.fn(),
  createActionChecklistItemAction: vi.fn(), deleteActionChecklistItemAction: vi.fn(),
  postActionDeliberationAction: vi.fn(), requestActionInputAction: vi.fn(),
  resolveActionDeliberationAction: vi.fn(), updateActionChecklistItemAction: vi.fn(),
  updateActionDeliberationAction: vi.fn(),
}));

import ActionsPage from "./page";
import ActionDetailPage from "./[actionId]/page";
import ActionEditPage from "./[actionId]/edit/page";

const action = {
  id: "synthetic-action",
  workspaceId: "synthetic-workspace",
  title: "Review synthetic action",
  bodyMd: "Synthetic notes only.",
  status: "OPEN",
  isPrivate: false,
  archivedAt: null,
  archiveReason: null,
  authorUserId: "synthetic-user",
  author: { displayName: "Synthetic Member", email: "synthetic@example.test" },
  assigneeMemberId: "synthetic-member",
  assigneeMember: { id: "synthetic-member", practiceEpoch: 1, user: { displayName: "Synthetic Member", email: "synthetic@example.test" } },
  circleId: null,
  circle: null,
  proposal: null,
  version: 1,
  priority: 1,
  dueAt: null,
  completedVia: null,
  checklistItemCount: 1,
  checklistCompletedCount: 0,
  createdAt: new Date("2026-01-01T12:00:00Z"),
};

const params = Promise.resolve({ workspaceId: "synthetic-workspace", actionId: action.id });
function renderIntl(children: React.ReactNode) {
  // The provider's TypeScript signature requires children in props for this node-only render.
  // eslint-disable-next-line react/no-children-prop
  return renderToStaticMarkup(React.createElement(NextIntlClientProvider, {
    locale: "en", messages, timeZone: "UTC", children,
  }));
}
const renderList = async (view = "list") => renderIntl(await ActionsPage({ params, searchParams: Promise.resolve({ view, scope: "workspace" }) }));
const renderDetail = async () => renderIntl(await ActionDetailPage({ params }));
const renderEdit = async () => renderIntl(await ActionEditPage({ params }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  mocks.workspace.mockResolvedValue({ slug: "jnj-demo" });
  mocks.membership.mockResolvedValue({ id: "synthetic-member", role: "ADMIN", isActive: true });
  mocks.members.mockResolvedValue([action.assigneeMember]);
  mocks.action.mockResolvedValue(action);
  mocks.actions.mockResolvedValue({ items: [action], total: 1 });
  mocks.actionCounts.mockResolvedValue({ DRAFT: 0, OPEN: 1, IN_PROGRESS: 0, COMPLETED: 0, ALL: 1 });
  mocks.actionsWithCounts.mockResolvedValue({items:[action],total:1,take:200,skip:0,page:1,pageCount:1,
    statusCounts:{DRAFT:0,OPEN:1,IN_PROGRESS:0,COMPLETED:0,ALL:1}});
});

afterEach(() => vi.unstubAllGlobals());

describe("Action pages in the read-only demo", () => {
  it.each(["list", "table", "kanban"])("keeps the %s view readable without mutation controls", async (view) => {
    const html = await renderList(view);
    expect(html).toContain(action.title);
    expect(html).toContain(`/actions/${action.id}`);
    expect(html).not.toContain('action="javascript:');
    expect(html).not.toContain('name="priority"');
    expect(html).not.toContain('name="dueAt"');
    expect(html).not.toContain(messages.actions.btnStart);
    expect(html).not.toContain(messages.actions.btnDelete);
  });

  it("shows checklist and references without detail mutation controls", async () => {
    const html = await renderDetail();
    expect(html).toContain(action.title);
    expect(html).toContain("Review synthetic checklist");
    expect(html).not.toContain("<form");
    expect(html).not.toContain(`/actions/${action.id}/edit`);
    expect(html).not.toContain(messages.actions.btnStart);
    expect(html).not.toContain(messages.actions.referenceSourcesHint);
  });

  it("does not expose the edit form through a direct edit URL", async () => {
    const html = await renderEdit();
    expect(html).toContain(messages.actions.editUnavailable);
    expect(html).not.toContain("<form");
  });

  it("keeps ordinary workspace action editing available", async () => {
    mocks.workspace.mockResolvedValue({ slug: "ordinary-workspace" });
    expect(await renderList()).toContain(messages.actions.btnStart);
    const detail = await renderDetail();
    expect(detail).toContain("Review synthetic checklist");
    expect(detail).toContain('name="status"');
    expect(detail).toContain(messages.actions.referenceSourcesHint);
    expect(await renderEdit()).toContain('name="title"');
  });

  it("checks membership before workspace data", async () => {
    mocks.membership.mockRejectedValueOnce(new Error("Not a member"));
    await expect(renderList()).rejects.toThrow("Not a member");
    expect(mocks.workspace).not.toHaveBeenCalled();
  });
});


describe("Action ownership", () => {
  beforeEach(() => {
    mocks.workspace.mockResolvedValue({ slug: "ordinary-workspace" });
    mocks.members.mockResolvedValue([
      { id: "second-member", practiceEpoch: 1, user: { displayName: " synthetic member ", email: "other@example.test" } },
      action.assigneeMember,
      { id: "blank-name", practiceEpoch: 1, user: { displayName: null, email: "private@example.test" } },
    ]);
  });

  it.each(["list", "table", "kanban"])("distinguishes an owner even when the namesake has no card in %s", async (view) => {
    const html = await renderList(view);
    expect(html).toContain(view === "kanban"
      ? 'class="nr-card-chip">Synthetic Member #49268fb262<'
      : "Assignee: Synthetic Member #49268fb262");
    expect(html).not.toContain("private@example.test");
  });

  it("keeps the same owner tag and selected ID from detail to edit", async () => {
    expect(await renderDetail()).toContain("Assignee: Synthetic Member #49268fb262");
    const html = await renderEdit();
    expect(html).toContain('value="synthetic-member" selected="">Synthetic Member #49268fb262</option>');
    expect(html).toContain('value="second-member">synthetic member #4ceec90693</option>');
    expect(html).toContain('value="blank-name">#6c2478a54d</option>');
    expect(html).not.toContain("private@example.test");
  });

  it("distinguishes a readable former owner from the one active namesake", async () => {
    mocks.members.mockResolvedValue([action.assigneeMember]);
    mocks.action.mockResolvedValueOnce({
      ...action,
      assigneeMemberId: "second-member",
      assigneeMember: { ...action.assigneeMember, id: "second-member" },
    });
    expect(await renderDetail()).toContain("Assignee: Synthetic Member #4ceec90693");
  });

  it("does not infer a missing assignee join from the directory", async () => {
    mocks.action.mockResolvedValueOnce({ ...action, assigneeMember: null });
    expect(await renderDetail()).not.toContain("Assignee: Synthetic Member");
  });
});

describe("Actions sorting integration", () => {
  it.each([
    ["due_asc", "priority"], ["due_desc", "priority"],
    ["created_asc", "priority"], ["created_desc", "priority"],
    ["date", "date"], ["alpha", "alpha"],
  ])("keeps legacy Kanban query ordering for %s", async (requestedSort, expectedSort) => {
    await ActionsPage({ params, searchParams: Promise.resolve({ view: "kanban", sort: requestedSort, page: "2" }) });
    expect(mocks.actions).toHaveBeenCalledWith(expect.anything(), "synthetic-workspace", expect.objectContaining({
      sort: expectedSort, take: 200, skip: 0, statuses: undefined,
    }));
    expect(mocks.actionCounts).not.toHaveBeenCalled();
  });

  it.each(["list", "table"])("shows exact per-action input counts on older %s pages", async (view) => {
    mocks.actionsWithCounts.mockResolvedValue({ items: [{ ...action, activeInputRequestCount: 2 }], total: 201,
      take:200,skip:200,page:2,pageCount:2,statusCounts:{DRAFT:0,OPEN:201,IN_PROGRESS:0,COMPLETED:0,ALL:201} });
    const html = renderIntl(await ActionsPage({ params, searchParams: Promise.resolve({ view, sort: "due_asc", page: "2" }) }));
    expect(mocks.actionsWithCounts).toHaveBeenCalledWith(expect.anything(), "synthetic-workspace", expect.objectContaining({
      sort: "due_asc", take: 200, page: 2,
    }));
    expect(html).toContain("2 input requests");
    expect(mocks.actions).not.toHaveBeenCalled();
    expect(mocks.actionCounts).not.toHaveBeenCalled();
  });
});
