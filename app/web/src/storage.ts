/**
 * Off-chain content storage (the question paper). Swap `storage` below for
 * a real `IpfsStorage`/`ArweaveStorage` implementation later -- callers
 * only ever see this interface, so nothing else changes.
 */
export interface StorageBackend {
  put(bytes: Uint8Array): Promise<{ uri: string; hash: Uint8Array }>;
  get(uri: string): Promise<Uint8Array>;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Local dev talks to vite.config.ts's storageMiddlewarePlugin at
// /__storage/ (filesystem-backed, see that file). A deployed build talks
// to the Vercel Function at /api/storage/ instead (Vercel Blob-backed, see
// api/storage/[key].ts) -- same PUT/GET-by-content-hash contract either
// way, so one class serves both, switching only the base path.
// Optional-chained so the module is importable outside Vite (node:test
// has no `import.meta.env`); Vite still substitutes the flag at build
// time, so the deployed bundle keeps only the "/api/storage" branch.
const STORAGE_BASE = import.meta.env?.DEV ? "/__storage" : "/api/storage";

/** Throws with the status in the message -- a silent failure here is what started all this. */
async function fetchBytes(url: string, bypassHttpCache = false): Promise<Uint8Array> {
  const res = await fetch(url, bypassHttpCache ? { cache: "reload" } : undefined);
  if (!res.ok) throw new Error(`not found in storage: ${url} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return toHex(new Uint8Array(digest));
}

/**
 * Drops a URL from every Cache Storage bucket this origin has.
 *
 * Iterates all buckets rather than opening sw.js's CACHE_NAME, so the
 * two can't drift apart -- the page would otherwise need to know a
 * constant that lives in a file it never imports.
 *
 * Best-effort by design: Cache Storage is absent in some private modes
 * and the whole point of calling this is that we are already recovering
 * from a bad response, so failing here must not replace a useful error
 * with a confusing one.
 */
async function evictFromCaches(url: string): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    const names = await caches.keys();
    await Promise.all(
      names.map(async (name) => {
        const cache = await caches.open(name);
        await cache.delete(url);
      })
    );
  } catch {
    /* no Cache Storage, or it refused -- the retry below still runs */
  }
}

/**
 * Content-addressed store, standing in for a real IPFS/Arweave upload
 * (backed today by either the local dev-server middleware or a Vercel
 * Blob-backed serverless function -- see STORAGE_BASE above) rather than
 * the browser's own localStorage -- localStorage is scoped to one browser
 * on one device, so a teacher's laptop and a student's phone could never
 * see the same content no matter how the network between them is set up.
 */
class HttpStorage implements StorageBackend {
  async put(bytes: Uint8Array): Promise<{ uri: string; hash: Uint8Array }> {
    const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
    const hash = new Uint8Array(digest);
    const key = toHex(hash);
    const res = await fetch(`${STORAGE_BASE}/${key}`, { method: "PUT", body: bytes as BodyInit });
    if (!res.ok) throw new Error(`storage upload failed: ${res.status}`);
    return { uri: `store://${key}`, hash };
  }

  /**
   * Fetches and *verifies* -- the key is the SHA-256 of the bytes, so
   * this store can always tell whether it got the object it asked for,
   * and until now never checked.
   *
   * It matters because of what sits in front of this request. sw.js
   * serves `/api/storage/` cache-first and never revalidates (correct
   * for immutable content, and unforgiving if a bad response ever lands
   * there): a captive portal, a carrier proxy, or a body truncated on a
   * flaky connection gets cached and then replayed forever. The caller
   * decrypts these bytes, and AES-GCM rejects them with a DOMException
   * carrying no message, so the symptom was an endless "failed to load
   * question paper:" with nothing after the colon and no way out --
   * reloading just served the same poisoned entry again.
   *
   * Verifying here turns that into something recoverable: drop the entry,
   * fetch once more, and only give up if the second copy is also wrong.
   */
  async get(uri: string): Promise<Uint8Array> {
    const key = uri.replace(/^store:\/\//, "");
    const url = `${STORAGE_BASE}/${key}`;

    const first = await fetchBytes(url);
    if ((await sha256Hex(first)) === key) return first;

    // `cache: "reload"` covers the HTTP cache; evictFromCaches covers the
    // service worker's, which `reload` does not reach -- cacheFirst hands
    // back its stored copy without ever consulting the request.
    await evictFromCaches(url);
    const second = await fetchBytes(url, true);
    if ((await sha256Hex(second)) === key) return second;

    // Still wrong after a clean refetch, so the bad copy is upstream of
    // this browser's caches. Leave nothing poisoned behind for the reload
    // the user is about to attempt.
    await evictFromCaches(url);
    throw new Error(
      "the question paper downloaded incorrectly and failed its integrity check -- " +
        "try again on a different network, or in a private window"
    );
  }
}

export const storage: StorageBackend = new HttpStorage();
