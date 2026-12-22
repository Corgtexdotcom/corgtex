export async function saveTourCompletion(workspaceId: string, tourKey: string, tourVersion: string) {
  const path = `/api/workspaces/${encodeURIComponent(workspaceId)}/onboarding`;
  const tour = { tourKey, tourVersion };
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tour),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (response.ok) return true;
    if (response.status < 500) return false;
  } catch {
    // A connection loss can hide a committed save. Check before offering another write.
  }

  try {
    const response = await fetch(`${path}?${new URLSearchParams(tour)}`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const state = await response.json();
    return state.tourKey === tourKey && state.tourVersion === tourVersion && Boolean(state.completedAt);
  } catch {
    return false;
  }
}
