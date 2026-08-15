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

/**
 * Dev-only content-addressed store, standing in for a real IPFS/Arweave
 * upload. Backed by a small filesystem-based endpoint on the Vite dev
 * server itself (see vite.config.ts's storageMiddlewarePlugin) rather than
 * the browser's own localStorage -- localStorage is scoped to one browser
 * on one device, so a teacher's laptop and a student's phone could never
 * see the same content no matter how the network between them is set up.
 * Every device testing against this app is already talking to the same
 * Vite server (that's how they loaded the page at all), so storing it
 * there means it's reachable from anywhere the app itself is.
 */
class DevServerStorage implements StorageBackend {
  async put(bytes: Uint8Array): Promise<{ uri: string; hash: Uint8Array }> {
    const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
    const hash = new Uint8Array(digest);
    const key = toHex(hash);
    const res = await fetch(`/__storage/${key}`, { method: "PUT", body: bytes as BodyInit });
    if (!res.ok) throw new Error(`storage upload failed: ${res.status}`);
    return { uri: `mock://${key}`, hash };
  }

  async get(uri: string): Promise<Uint8Array> {
    const key = uri.replace(/^mock:\/\//, "");
    const res = await fetch(`/__storage/${key}`);
    if (!res.ok) throw new Error(`not found in storage: ${uri}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

export const storage: StorageBackend = new DevServerStorage();
