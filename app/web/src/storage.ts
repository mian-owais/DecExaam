/**
 * Off-chain content storage (the question paper). Swap `storage` below for
 * a real `IpfsStorage`/`ArweaveStorage` implementation later -- callers
 * only ever see this interface, so nothing else changes.
 */
export interface StorageBackend {
  put(bytes: Uint8Array): Promise<{ uri: string; hash: Uint8Array }>;
  get(uri: string): Promise<Uint8Array>;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Dev-only content-addressed store backed by localStorage, standing in for
 * a real IPFS/Arweave upload. Content is public once "uploaded" here just
 * like real IPFS/Arweave would be -- the app is what withholds it from the
 * UI before unlock, not this store.
 */
class LocalMockStorage implements StorageBackend {
  private prefix = "decexam:storage:";

  async put(bytes: Uint8Array): Promise<{ uri: string; hash: Uint8Array }> {
    const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
    const hash = new Uint8Array(digest);
    const key = Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
    const uri = `mock://${key}`;
    localStorage.setItem(this.prefix + uri, toBase64(bytes));
    return { uri, hash };
  }

  async get(uri: string): Promise<Uint8Array> {
    const stored = localStorage.getItem(this.prefix + uri);
    if (stored === null) throw new Error(`not found in mock storage: ${uri}`);
    return fromBase64(stored);
  }
}

export const storage: StorageBackend = new LocalMockStorage();
