/**
 * A question's optional prompt image -- embedded as a base64 `data:` URI
 * directly inside the encrypted question paper (see questionTypes.ts's
 * `Question.imageDataUri` doc comment for why it lives there rather than
 * in the app's separate, public image store).
 *
 * Because every image rides inside the SAME ciphertext blob that
 * storage.ts uploads in one PUT, and that PUT lands on api/storage/[key].ts
 * -- held under Vercel's 4.5MB serverless request-body limit (see that
 * file's own MAX_IMAGE_BYTES comment) -- every upload is resized and
 * re-compressed client-side before it's ever embedded, rather than just
 * accepted-or-rejected at whatever size the user's file happens to be.
 * A phone photo (routinely several MB) becomes a small, still-legible
 * JPEG instead of being turned away outright. A cumulative cap across
 * the whole paper still applies on top of that -- see
 * MAX_TOTAL_QUESTION_IMAGE_BYTES.
 */

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/**
 * Sanity cap on the *original* upload, before any processing -- rejected
 * outright rather than handed to `createImageBitmap`, which would
 * otherwise happily try to decode (and briefly hold in memory) an
 * arbitrarily huge file on a click.
 */
const MAX_RAW_INPUT_BYTES = 20 * 1024 * 1024;

/** Target ceiling for one question's image, AFTER compression -- what actually lands in the paper. */
export const MAX_QUESTION_IMAGE_BYTES = 300 * 1024;

/**
 * Cap on the combined length of every question's `imageDataUri` string in
 * one paper. Budgeted directly in base64-string bytes (not raw file
 * bytes) since that string is what actually lands in the JSON that gets
 * encrypted and uploaded -- 3MB of that leaves comfortable headroom under
 * the 4.5MB request-body ceiling for prompt/option text, JSON structure,
 * and the AES-GCM overhead, even for a full 120-question paper.
 */
export const MAX_TOTAL_QUESTION_IMAGE_BYTES = 3 * 1024 * 1024;

const MAX_DIMENSION_PX = 1280;
const COMPRESSION_ATTEMPTS = [
  { maxDimension: MAX_DIMENSION_PX, quality: 0.82 },
  { maxDimension: MAX_DIMENSION_PX, quality: 0.6 },
  { maxDimension: Math.round(MAX_DIMENSION_PX * 0.75), quality: 0.5 },
  { maxDimension: Math.round(MAX_DIMENSION_PX * 0.5), quality: 0.4 },
];

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("couldn't process that image"))), "image/jpeg", quality);
  });
}

/**
 * Draws `bitmap` onto a canvas no larger than `maxDimension` on its
 * longest side, then re-encodes as JPEG at `quality`. Always outputs
 * JPEG regardless of input format -- flattens PNG/GIF transparency onto a
 * white background first (a clean default for a diagram/photo, and the
 * same "no format-dependent surprise" reasoning brandLogo.ts's own
 * GIF-exclusion comment already applies elsewhere: everything renders
 * identically everywhere afterward because it's always a static JPEG).
 */
async function drawAndEncode(bitmap: ImageBitmap, maxDimension: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("couldn't process that image");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  return canvasToBlob(canvas, quality);
}

/**
 * Resizes and re-compresses `file` until it fits `MAX_QUESTION_IMAGE_BYTES`,
 * stepping down through progressively smaller dimensions/qualities.
 * Returns the smallest attempt even if the last one is still over the
 * target -- readQuestionImage's own cumulative-budget check is what
 * ultimately decides whether that's acceptable, not this function.
 */
async function compressImage(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("couldn't read this image -- please choose a different file.");
  }
  try {
    let best: Blob | null = null;
    for (const { maxDimension, quality } of COMPRESSION_ATTEMPTS) {
      const blob = await drawAndEncode(bitmap, maxDimension, quality);
      if (!best || blob.size < best.size) best = blob;
      if (blob.size <= MAX_QUESTION_IMAGE_BYTES) return blob;
    }
    return best!;
  } finally {
    bitmap.close();
  }
}

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("couldn't read that file"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Validates, compresses, then reads `file` as a base64 `data:` URI, ready
 * to embed as a `Question.imageDataUri`. `otherImageBytes` is the
 * caller's sum of every other draft's `imageDataUri.length` -- the
 * cumulative budget check runs AFTER compression, against what will
 * actually be embedded, not the original file size. Throws with a
 * user-facing message on any failure.
 */
export async function readQuestionImage(file: File, otherImageBytes: number): Promise<string> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error("Please choose a PNG, JPEG, WebP, or GIF image.");
  }
  if (file.size > MAX_RAW_INPUT_BYTES) {
    throw new Error(`Image is too large (max ${Math.round(MAX_RAW_INPUT_BYTES / 1024 / 1024)}MB).`);
  }

  const compressed = await compressImage(file);
  const imageDataUri = await blobToDataUri(compressed);

  if (otherImageBytes + imageDataUri.length > MAX_TOTAL_QUESTION_IMAGE_BYTES) {
    const remainingKb = Math.max(0, Math.round((MAX_TOTAL_QUESTION_IMAGE_BYTES - otherImageBytes) / 1024));
    throw new Error(
      `This test's images would add up to too much data even after compression (max ${Math.round(MAX_TOTAL_QUESTION_IMAGE_BYTES / 1024 / 1024)}MB total across all questions -- about ${remainingKb}KB of room left). Remove an image from another question first.`
    );
  }

  return imageDataUri;
}

/** Sum of every OTHER question's image size (in encoded-string bytes), for the cumulative budget check above. */
export function totalOtherImageBytes(imageDataUris: (string | undefined)[], excludeIndex: number): number {
  return imageDataUris.reduce((sum, uri, i) => (i === excludeIndex || !uri ? sum : sum + uri.length), 0);
}
