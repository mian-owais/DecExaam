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
    // `list()` is billed as a Vercel Blob "Advanced Operation" (a low
    // free-tier quota -- 2,000/month on Hobby); a plain fetch of the
    // public blob URL is a much cheaper "Simple Operation". Every question-
    // paper GET (once per student per page load, in TakeTest.tsx/
    // ResultsPage.tsx) was paying the advanced-operation cost just to
    // rediscover a URL that's actually deterministic: `addRandomSuffix:
    // false` at PUT time means the pathname is always exactly `key`, so
    // once the store's own base hostname is known, the full URL never
    // needs looking up. Set BLOB_BASE_URL (Vercel dashboard -> Storage ->
    // the blob store -> "Base URL") as a project env var to skip list()
    // entirely; without it, this falls back to the original list()-based
    // lookup so nothing breaks before that's configured.
    const baseUrl = process.env.BLOB_BASE_URL;
    if (baseUrl) {
      res.redirect(302, `${baseUrl.replace(/\/$/, "")}/${key}`);
      return;
    }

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
