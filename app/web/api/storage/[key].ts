import type { VercelRequest, VercelResponse } from "@vercel/node";
import { put, list } from "@vercel/blob";
import { requireAccountRole, requireTeacherWallet } from "../_auth.js";

// Raw binary PUT body -- read the stream ourselves rather than relying on
// Vercel's default JSON/form body parsing, mirroring vite.config.ts's own
// dev-server middleware, which does the same thing for the same reason
// (the uploaded question-paper ciphertext is an opaque byte blob, not
// JSON/form data).
export const config = { api: { bodyParser: false } };

// Blog featured images are the one caller that wants a real, browser-
// renderable content type instead of the default opaque octet-stream --
// an allowlist rather than accepting an arbitrary caller-supplied string,
// since that string is handed straight to the browser as the blob's
// Content-Type on every future GET.
const IMAGE_CONTENT_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
// Held under Vercel's own 4.5MB serverless request-body limit, which
// rejects a larger upload at the platform edge before this function is
// ever invoked -- so a limit above that would surface as an opaque
// platform error instead of the friendly 413 below. Keep in sync with
// MAX_IMAGE_BYTES in src/blogImages.ts, which rejects it client-side
// first so the user never waits on a doomed upload.
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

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
    // Opt-in, not the default: every existing caller (the encrypted
    // question paper) keeps writing plain octet-stream with no auth
    // check at all, exactly as before -- only a request that explicitly
    // asks for a recognized image content type is treated as an
    // authenticated image upload (blog featured image OR a creator's
    // brand logo, src/brandLogo.ts) and gated below.
    const rawContentType = req.query.contentType;
    const requestedType = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
    const isImageUpload = !!requestedType && IMAGE_CONTENT_TYPES.has(requestedType);

    if (isImageUpload) {
      // A registering creator has proven wallet control via a signed
      // wallet challenge (requireTeacherWallet) but is neither an editor/admin nor
      // even approved yet -- that's the whole point of uploading a logo
      // *during* registration. Checked first since it's a plain JWT
      // verify with no DB round-trip, unlike requireAccountRole below,
      // which re-reads the students table on every call.
      const isCreatorWallet = !!requireTeacherWallet(req);
      if (!isCreatorWallet) {
        const caller = await requireAccountRole(req);
        if (!caller) return void res.status(401).json({ error: "not signed in" });
        if (caller.role !== "editor" && caller.role !== "admin") {
          return void res.status(403).json({ error: "editor, admin, or a signed-in creator wallet is required" });
        }
      }
    }

    const body = await readRawBody(req);
    if (isImageUpload && body.byteLength > MAX_IMAGE_BYTES) {
      res.status(413).json({ error: "image too large (max 4MB)" });
      return;
    }

    await put(key, body, {
      access: "public",
      addRandomSuffix: false,
      contentType: isImageUpload ? requestedType : "application/octet-stream",
      // Required since @vercel/blob v1: put() throws by default when the
      // pathname already exists. That default is wrong for this store
      // specifically -- the key IS the SHA-256 of the body, so a repeat
      // PUT is always byte-identical content and overwriting it is a
      // no-op. Without this, re-uploading the same image (or simply
      // retrying after a failed attempt) 500s instead of succeeding.
      allowOverwrite: true,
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
    // Safe to cache forever: `key` is the SHA-256 of the bytes (see
    // storage.ts's put()), so a given URL can never point at different
    // content. Without this, Vercel defaults a function response to
    // `max-age=0, must-revalidate` -- measured live -- so every image view
    // and every question-paper read re-invoked this function and, on the
    // list() path below, spent another Advanced Operation. The redirect
    // itself is what gets cached here; the blob host sets its own headers
    // on the bytes.
    res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");

    const baseUrl = process.env.BLOB_BASE_URL;
    if (baseUrl) {
      res.redirect(302, `${baseUrl.replace(/\/$/, "")}/${key}`);
      return;
    }

    const { blobs } = await list({ prefix: key, limit: 1 });
    const match = blobs.find((b) => b.pathname === key);
    if (!match) {
      // A miss must not be cached for a year -- the blob may simply not
      // have been written yet.
      res.setHeader("Cache-Control", "no-store");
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
