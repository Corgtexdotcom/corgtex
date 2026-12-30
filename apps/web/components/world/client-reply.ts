// Use a plain workspace-relative link so the message carries no client
// text or sender URL. The destination checks the reader's live access.
export function requestPath(id: string, version?: number) {
  return "/world?batchId=" + encodeURIComponent(id) + (version ? "&replyVersion=" + version : "");
}

// Recognize just our final line in a private chat. Keep offers, arbitrary
// URLs and notes untouched. Never use the sender's text as the anchor URL.
export function chatContent({ kind, body }: { kind: string; body: string }) {
  const link = kind === "CHAT" && /\n\/world\?batchId=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})&replyVersion=([1-9]\d{0,9})$/i.exec(body);
  if (!link || !link.index) return { text: body };
  const version = Number(link[2]);
  return { text: body.slice(0, link.index), path: requestPath(link[1], version), version };
}

type Reply = { clientReplyAt?: string; version: number };

// The task can cite several replies, even on one request. Compare each
// link separately, without inferring a decision from the latest message.
export function hasNewerReply(service: Reply | undefined, sourceVersion?: number) {
  return !!service?.clientReplyAt && sourceVersion !== undefined && sourceVersion < service.version;
}

// An offer can be written long after the task was created. Use its own
// timestamp so a new handoff about an older reply is not marked outdated.
export function replyAfterNote(batches: readonly { service?: Reply }[] | undefined, createdAt: string) {
  const sent = Date.parse(createdAt);
  return !!batches?.some(({ service }) => service?.clientReplyAt && Date.parse(service.clientReplyAt) > sent);
}
