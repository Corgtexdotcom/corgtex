import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { commandWorldInbox, readWorldInbox } from "./world-inbox";

const actor = { kind: "user", user: { id: "alice", displayName: "Alice", email: "alice@example.test" } } as const;
const chat = { kind: "CHAT", requestId: randomUUID(), recipientId: "bob", body: "Can you take the shift?" };
const offer = { ...chat, kind: "OFFER", actionId: "shift", expectedVersion: 1, expectedUpdatedAt: new Date().toISOString() };

describe("world inbox boundary", () => {
  it("rejects impersonation, invalid messages, transfer shortcuts and incomplete action revisions", async () => {
    for (const input of [
      { ...chat, senderId: "eve" }, { ...chat, workspaceId: "other" }, { ...chat, body: "  " },
      { ...chat, body: "hello\0" }, { ...chat, body: "x".repeat(2001) }, { ...chat, requestId: "" },
      { ...offer, expectedVersion: 0 }, { ...offer, expectedUpdatedAt: "tomorrow" }, { ...offer, accepted: true },
      { ...offer, kind: "ACCEPT", offerId: randomUUID() }, { ...chat, kind: "TRANSFER" },
      { kind: "DECLINE", requestId: randomUUID(), offerId: "unknown" },
    ]) {
      await expect(commandWorldInbox(actor, "org", input)).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
    }
  });

  it("does not allow filtering the inbox by another viewer or unbounded history offsets", async () => {
    await expect(readWorldInbox(actor, "org", { before: "yesterday" })).rejects.toMatchObject({ status: 400 });
    await expect(readWorldInbox(actor, "org", { ...{ viewerId: "bob" }, peerId: "eve" })).rejects.toMatchObject({ status: 400 });
  });
});
