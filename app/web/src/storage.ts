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
const STORAGE_BASE = import.meta.env.DEV ? "/__storage" : "/api/storage";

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

  async get(uri: string): Promise<Uint8Array> {
    const key = uri.replace(/^store:\/\//, "");
    const res = await fetch(`${STORAGE_BASE}/${key}`);
    if (!res.ok) throw new Error(`not found in storage: ${uri}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

export const storage: StorageBackend = new HttpStorage();
