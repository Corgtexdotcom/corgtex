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
