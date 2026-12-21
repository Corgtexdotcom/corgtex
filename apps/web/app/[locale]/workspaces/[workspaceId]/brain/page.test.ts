import { createElement } from "react";
import type { KnowledgeCitation } from "@corgtex/knowledge";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import es from "@/messages/es.json";

const current = vi.hoisted(() => ({
  locale: "en" as "en" | "es",
  answer: vi.fn<() => Promise<{answer: string; citations: KnowledgeCitation[]}>>(),
  readable: vi.fn(async () => new Set(["rule"])),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "brain") => {
    const { createTranslator } = await import("next-intl");
    const messages = current.locale === "en"
      ? (await import("@/messages/en.json")).default
      : (await import("@/messages/es.json")).default;
    return createTranslator({ locale: current.locale, messages, namespace });
  },
}));

vi.mock("@/lib/auth", () => ({
  requirePageActor: async () => ({ kind: "user", user: { id: "synthetic-user" } }),
}));

vi.mock("@corgtex/domain", () => ({
  requireWorkspaceMembership: async () => ({ id: "synthetic-member", role: "ADMIN" }),
  listArticles: async () => ({ items: [] }),
  listMeetingDirectory: async () => ({ items: [], complete: true, nextCursor: null }),
  listDocumentDirectory: async (_actor: unknown, _workspaceId: string, { ids }: { ids?: string[] }) => ({
    items: ids?.includes("brief") ? [{ id: "brief" }] : [], complete: true, nextCursor: null,
  }),
  resolveKnowledgeAccessDomains: async () => [],
  readableArtifactIds: current.readable,
}));

// Directory counts are exercised separately against PostgreSQL.
vi.mock("./article-type-counts", async (importOriginal) => ({
  ...await importOriginal<typeof import("./article-type-counts")>(),
  listBrainArticleTypeCounts: vi.fn(async () => ({counts:[],complete:true})),
  listBrainPendingSourceCount: vi.fn(async () => ({count:0,complete:true})),
}));

vi.mock("@corgtex/knowledge", () => ({
  answerKnowledgeQuestion: current.answer,
  searchIndexedKnowledge: async () => [],
}));

vi.mock("@corgtex/shared", () => ({
  prisma: {
    brainArticle: { findMany: async () => [{ id: "rule", slug: "translation-rule" }] },
    meeting: { findMany: async () => [{ id: "review" }] },
  },
}));

vi.mock("../KnowledgeFileUploader", () => ({ KnowledgeFileUploader: () => null }));
vi.mock("./actions", () => ({
  createArticleAction: async () => undefined,
  publishArticleAction: async () => undefined,
  returnArticleToDraftAction: async () => undefined,
}));

import BrainPage from "./page";

async function renderPage(locale: "en" | "es", question?: string) {
  current.locale = locale;
  const tree = await BrainPage({
    params: Promise.resolve({ workspaceId: "synthetic-workspace" }),
    searchParams: Promise.resolve({ question }),
  });
  // next-intl requires children in the provider props type for this server render fixture.
  // eslint-disable-next-line react/no-children-prop
  return renderToStaticMarkup(createElement(NextIntlClientProvider, {
    locale, messages: locale === "en" ? en : es, timeZone: "UTC", children: tree,
  }));
}

describe("Brain accessible names", () => {
  it.each(["en", "es"] as const)("names search, questions and article controls in %s", async (locale) => {
    const html = await renderPage(locale);
    const t = createTranslator({ locale, messages: locale === "en" ? en : es, namespace: "brain" });

    expect(html).toContain(`<input aria-label="${t("searchBrain")}"`);
    expect(html).toContain(`name="question" aria-label="${t("askAgent")}"`);
    expect(html).toContain(`<select name="type" aria-label="${t("labelType")}">`);
    expect(html).toContain(`<select name="authority" aria-label="${t("labelAuthority")}">`);
    expect(html).toContain('name="bodyMd"');
    expect(html).toContain('name="workspaceId" value="synthetic-workspace"');
  });
});

describe("Brain answer sources", () => {
  const rule: KnowledgeCitation = {
    sourceType: "BRAIN_ARTICLE", sourceId: "rule", title: "Translation rule", chunkId: "rule-1",
    chunkIndex: 0, snippet: "The review coordinator decides. Obtain written consent before publication and record the review date.",
  };

  it("links sources outside the directory without a search and keeps each passage number", async () => {
    current.answer.mockResolvedValueOnce({
      answer: "Check the agreement [1] and minutes [2].",
      citations: [
        rule,
        { ...rule, sourceType: "MEETING", sourceId: "review", title: "Review", chunkId: "review-1" },
        { ...rule, chunkIndex: 1, chunkId: "rule-2", snippet: "Second passage" },
        { ...rule, sourceType: "DOCUMENT", sourceId: "brief", title: null, chunkId: "brief-1" },
      ],
    });
    const html = await renderPage("es", "Who can approve translations?");
    const link = '<a href="/workspaces/synthetic-workspace/brain/translation-rule">Translation rule</a>';
    expect(html).toContain(`[1] ${link}`);
    expect(html).toContain('[2] <a href="/workspaces/synthetic-workspace/meetings/review">Review</a>');
    expect(html).toContain(`[3] ${link}`);
    expect(html).toContain(`[4] ${es.brain.searchSourceDocument}</strong>`);
    expect(html).toContain(rule.snippet);
    expect(html).toContain("Second passage");
  });

  it("withholds an answer if a cited article becomes unreadable during the page request", async () => {
    current.answer.mockResolvedValueOnce({ answer: "Withdrawn advice [1]", citations: [rule] });
    current.readable.mockResolvedValueOnce(new Set());
    const html = await renderPage("en", "Who decides?");
    expect(html).toContain(en.brain.answerSourceUnavailable);
    expect(html).not.toContain("Withdrawn advice");
    expect(html).not.toContain("Translation rule");
    expect(html).not.toContain(rule.snippet);
    expect(html).not.toContain("translation-rule");
  });

  it("keeps the explanation when the agent finds no evidence", async () => {
    current.answer.mockResolvedValueOnce({ answer: "No supporting evidence.", citations: [] });
    const html = await renderPage("en", "Any guidelines?");
    expect(html).toContain("No supporting evidence.");
    expect(html).not.toContain(en.brain.sourcesUsed);
  });
});
