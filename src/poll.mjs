// Waiting for a release to finish processing on the server (POST answers 202 right away).

export const POLL_TIMEOUT_MS = 120_000;
const DONE = new Set(["processed", "failed"]);

/**
 * Call `get()` until the release is processed or failed, or `timeoutMs` passes.
 * Returns { view, timedOut }. `onWait(view)` is called once per poll while it is still running.
 */
export async function waitForRelease(get, { timeoutMs = POLL_TIMEOUT_MS, intervalMs = 2_000, maxIntervalMs = 5_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), onWait } = {}) {
  const start = now();
  let wait = intervalMs;
  let view = null;
  for (;;) {
    view = await get();
    if (DONE.has(view?.status)) return { view, timedOut: false };
    const left = timeoutMs - (now() - start);
    if (left <= 0) return { view, timedOut: true };
    onWait?.(view);
    await sleep(Math.min(wait, left));
    wait = Math.min(Math.round(wait * 1.5), maxIntervalMs);
  }
}
