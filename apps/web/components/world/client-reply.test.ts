import { expect, it } from "vitest";
import { hasNewerReply, replyAfterNote } from "./client-reply";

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
