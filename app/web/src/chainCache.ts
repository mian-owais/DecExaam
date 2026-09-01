/**
 * A tiny in-memory cache for the app's few genuinely expensive chain reads
 * (`listTestSessions`, `fetchAllTestListings`) -- built because Home and a
 * dashboard both want the same `listTestSessions()` result within seconds
 * of each other (navigating Home -> "Your tests" would otherwise re-pay
 * the app's single most credit-expensive call for data that hasn't
 * changed). Deliberately not a general-purpose cache: two fixed keys, a
 * short TTL, nothing persisted across a reload.
 *
 * Caches the *promise*, not the resolved value -- two components mounting
 * in the same tick (e.g. Home's stat row and its history table) share one
 * in-flight request instead of firing two, and a slow response doesn't
 * leave a second caller re-requesting mid-flight.
 */

type Entry<T> = { promise: Promise<T>; expiresAt: number };

const store = new Map<string, Entry<unknown>>();

/**
 * Returns the cached promise for `key` if it's not expired, otherwise
 * calls `fn` and caches the new promise. A rejected promise is evicted
 * immediately (not left pinned until its TTL) so a transient RPC failure
 * doesn't force every caller to wait out the full window before retrying.
 */
export function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const existing = store.get(key);
  if (existing && existing.expiresAt > Date.now()) {
    return existing.promise as Promise<T>;
  }

  const promise = fn().catch((err) => {
    if (store.get(key)?.promise === promise) store.delete(key);
    throw err;
  });
  store.set(key, { promise, expiresAt: Date.now() + ttlMs });
  return promise;
}

/** Drops cached entries whose key starts with `prefix` (or everything, if omitted) -- called after a mutation that would otherwise still show stale data (e.g. `closeSession` deleting a test). */
export function invalidate(prefix?: string): void {
  if (prefix === undefined) {
    store.clear();
    return;
  }
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}
