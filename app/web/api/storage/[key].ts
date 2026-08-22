import type { VercelRequest, VercelResponse } from "@vercel/node";
import { put, list } from "@vercel/blob";

// Raw binary PUT body -- read the stream ourselves rather than relying on
// Vercel's default JSON/form body parsing, mirroring vite.config.ts's own
// dev-server middleware, which does the same thing for the same reason
// (the uploaded question-paper ciphertext is an opaque byte blob, not
// JSON/form data).
export const config = { api: { bodyParser: false } };

function readRawBody(req: VercelRequest): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const rawKey = req.query.key;
  const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
  if (!key || !/^[a-f0-9]{64}$/.test(key)) {
    res.status(400).send("bad key");
    return;
  }

  if (req.method === "PUT") {
    const body = await readRawBody(req);
    await put(key, body, {
      access: "public",
      addRandomSuffix: false,
      contentType: "application/octet-stream",
    });
    res.status(204).end();
    return;
  }

  if (req.method === "GET") {
    // Content-addressed pathname (addRandomSuffix: false above) means the
    // exact `key` stored under can be looked up via a prefix match,
    // without needing to know or store the blob store's own base hostname.
    const { blobs } = await list({ prefix: key, limit: 1 });
    const match = blobs.find((b) => b.pathname === key);
    if (!match) {
      res.status(404).send("not found");
      return;
    }
    // fetch() in storage.ts follows redirects transparently, so this
    // avoids re-proxying the bytes through the function.
    res.redirect(302, match.url);
    return;
  }

  res.status(405).send("method not allowed");
}
