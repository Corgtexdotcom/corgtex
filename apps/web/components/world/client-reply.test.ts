import { expect, it } from "vitest";
import { chatContent, hasNewerReply, replyAfterNote, requestPath } from "./client-reply";

const service = { version: 7, clientReplyAt: "2026-12-29T10:30:32.500Z" };

it("marks just the older source after merging tasks on the same request", () => {
  expect([4, 7].map(version => hasNewerReply(service, version))).toEqual([true, false]);
  expect(hasNewerReply(service)).toBe(false);
  expect(hasNewerReply(undefined, 4)).toBe(false);
  expect(hasNewerReply({ version: 7 }, 4)).toBe(false);
});

it("compares the offer time separately from the source version across visible requests", () => {
  const links = [{}, { service: { version: 8 } }, { service }];
  expect(replyAfterNote(links, "2026-12-29T11:30:32.499+01:00")).toBe(true);
  expect(replyAfterNote(links, service.clientReplyAt)).toBe(false);
  expect(replyAfterNote(links, "2026-12-29T10:30:33Z")).toBe(false);
  expect(replyAfterNote(undefined, "2026-12-29T10:00:00Z")).toBe(false);
});

it("preserves the question and opens the exact request revision even for namesakes", () => {
  const first = "dac8f883-f644-4411-8fbf-9c19df2e73b2";
  const second = "dac8f883-f644-4411-8fbf-9c19df2e73b3";
  const text = "Spring guide\nWhich proof can we print?";
  for (const id of [first, second]) {
    const path = "/world?batchId=" + id + "&replyVersion=11";
    const body = text + "\n" + requestPath(id, 11);
    expect(chatContent({ kind: "CHAT", body })).toEqual({ text, version: 11, path });
    expect(chatContent({ kind: "OFFER", body })).toEqual({ text: body });
  }
});

it("never turns other destinations or text inside a message into request links", () => {
  const path = requestPath("dac8f883-f644-4411-8fbf-9c19df2e73b2", 11);
  for (const line of ["/world", "https://example.org" + path, "/" + path, path + "&next=/",
    path + "\nmore", requestPath("../other", 11), path.replace("=11", "=0")]) {
    const body = "See\n" + line;
    expect(chatContent({ kind: "CHAT", body })).toEqual({ text: body });
  }
});
