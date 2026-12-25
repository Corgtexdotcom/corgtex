export function adviceRequestUrl(path: string, id: string) {
  return `${path}?adviceRequestId=${encodeURIComponent(id)}#advice-requests`;
}

export function resolveWorkspaceEntityUrl(
  workspaceId: string,
  entityType: string | null,
  entityId: string | null,
  adviceRequestId?: string,
): string | null {
  if (!entityType || !entityId) return null;

  const normalizedType = entityType.toLowerCase();
  if (["proposal", "tension", "action"].includes(normalizedType)) {
    const path = `/workspaces/${workspaceId}/${normalizedType}s/${entityId}`;
    return adviceRequestId ? adviceRequestUrl(path, adviceRequestId) : path;
  }
  if (normalizedType === "brainarticle") return `/workspaces/${workspaceId}/brain/${entityId}`;
  if (normalizedType === "meeting") return `/workspaces/${workspaceId}/meetings/${entityId}`;
  if (normalizedType === "goal") return `/workspaces/${workspaceId}/goals?goalId=${encodeURIComponent(entityId)}`;
  if (normalizedType === "workspacepermalink") return `/workspaces/${workspaceId}/items/${entityId}`;
  if (normalizedType === "adviceprocess") return `/workspaces/${workspaceId}/proposals?status=OPEN`;
  if (normalizedType === "advicerecord") return `/workspaces/${workspaceId}/proposals?status=OPEN`;
  if (normalizedType === "spend" || normalizedType === "spendrequest") return `/workspaces/${workspaceId}/finance`;
  if (normalizedType === "conversationsession") return `/workspaces/${workspaceId}/chat?session=${entityId}`;

  return null;
}
