/**
 * Reading a QR code back out of pixels -- the inverse of qrCode.ts, which
 * only ever writes them.
 *
 * Kept in its own module rather than added to qrCode.ts because that file
 * is pure, dependency-free, and imported by certificateImage.ts on every
 * certificate render. Decoding drags in jsQR and a canvas; encoding
 * shouldn't have to carry either.
 *
 * Why this exists at all: the address that makes a downloaded certificate
 * verifiable is spliced into the file's bytes, and printing, photographing
 * or photocopying strips it. The printed QR is the only identifier that
 * survives paper, so this is what makes a printed certificate checkable.
 */

type Inversion = "dontInvert" | "attemptBoth";
type JsQrFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: Inversion }
) => { data: string } | null;

/**
 * jsQR is ~58KB gzipped and most visitors never scan anything, so it is
 * fetched on first use rather than bundled into the page.
 *
 * The `default ?? module` dance is load-bearing, not defensive noise: jsQR
 * ships a UMD bundle with no ESM build, and Vite's dev prebundle and the
 * production Rollup build disagree about whether such a namespace *is* the
 * function or wraps it in `.default`.
 */
let jsQrLoader: Promise<JsQrFn> | null = null;
function loadJsQr(): Promise<JsQrFn> {
  jsQrLoader ??= import("jsqr").then((mod) => {
    const fn = (mod as unknown as { default?: JsQrFn }).default ?? (mod as unknown as JsQrFn);
    if (typeof fn !== "function") throw new Error("QR decoder failed to load");
    return fn;
  });
  return jsQrLoader;
}

/** Matches questionImage.ts -- refuse absurd input before handing it to createImageBitmap. */
const MAX_INPUT_BYTES = 20 * 1024 * 1024;

/** Give the browser a frame to paint between passes: jsQR is synchronous and cannot be interrupted once entered. */
function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

/**
 * The one place pixels become a string. Pure over ImageData so it could
 * move into a worker later without touching a caller.
 */
export async function decodeQrFromImageData(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  inversion: Inversion = "dontInvert"
): Promise<string | null> {
  const jsQR = await loadJsQr();
  return jsQR(data, width, height, { inversionAttempts: inversion })?.data ?? null;
}

/**
 * Draws `bitmap` into `canvas` at no more than `maxDimension` on its long
 * side, halving repeatedly on the way down.
 *
 * The halving matters. A single draw from 4000px straight to 1000px
 * box-filters neighbouring QR modules into each other on some engines and
 * the code stops being locatable -- which looks exactly like "the photo
 * was too blurry" and isn't.
 */
function drawScaled(canvas: HTMLCanvasElement, bitmap: ImageBitmap, maxDimension: number): ImageData | null {
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = Math.min(1, maxDimension / longest);
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  let srcW = bitmap.width;
  let srcH = bitmap.height;
  let source: CanvasImageSource = bitmap;
  let scratch: HTMLCanvasElement | null = null;

  while (srcW > targetW * 2 && srcH > targetH * 2) {
    const halfW = Math.max(targetW, Math.round(srcW / 2));
    const halfH = Math.max(targetH, Math.round(srcH / 2));
    const next = document.createElement("canvas");
    next.width = halfW;
    next.height = halfH;
    const nextCtx = next.getContext("2d");
    if (!nextCtx) break;
    nextCtx.imageSmoothingEnabled = true;
    nextCtx.imageSmoothingQuality = "high";
    nextCtx.drawImage(source, 0, 0, halfW, halfH);
    if (scratch) scratch.width = scratch.height = 0;
    scratch = next;
    source = next;
    srcW = halfW;
    srcH = halfH;
  }

  canvas.width = targetW;
  canvas.height = targetH;
  ctx.drawImage(source, 0, 0, targetW, targetH);
  if (scratch) scratch.width = scratch.height = 0;
  return ctx.getImageData(0, 0, targetW, targetH);
}

/**
 * Passes tried in order, cheapest first, stopping at the first hit.
 *
 * `tiles` splits the frame into an overlapping grid and decodes each cell
 * separately -- jsQR locates a code by scanning the whole image, so a QR
 * that is a small part of a photo of a whole certificate on a desk can be
 * present and still not be found at full-frame scale. Inversion is last
 * because it roughly doubles the work, and only helps for a photo of a
 * screen or a negative print.
 */
const ATTEMPTS: { maxDimension: number; tiles: number; inversion: Inversion }[] = [
  { maxDimension: 1000, tiles: 1, inversion: "dontInvert" },
  { maxDimension: 1600, tiles: 1, inversion: "dontInvert" },
  { maxDimension: 2000, tiles: 2, inversion: "dontInvert" },
  { maxDimension: 1600, tiles: 1, inversion: "attemptBoth" },
];

/** Stops a pathological image from occupying the tab indefinitely. */
const DECODE_DEADLINE_MS = 8000;

/** Decodes the QR in an uploaded image, or null if there isn't a readable one. Never throws for bad input. */
export async function decodeQrFromImage(file: Blob): Promise<string | null> {
  if (file.size > MAX_INPUT_BYTES) return null;

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }

  const startedAt = Date.now();
  const canvas = document.createElement("canvas");
  try {
    for (const { maxDimension, tiles, inversion } of ATTEMPTS) {
      if (Date.now() - startedAt > DECODE_DEADLINE_MS) return null;
      // A small image is already under every cap, so every attempt would
      // rasterise the identical pixels; only inversion and tiling would
      // differ.
      if (maxDimension > Math.max(bitmap.width, bitmap.height) && tiles === 1 && inversion === "dontInvert") {
        if (maxDimension !== ATTEMPTS[0].maxDimension) continue;
      }

      await yieldToPaint();
      const full = drawScaled(canvas, bitmap, maxDimension);
      if (!full) return null;

      if (tiles === 1) {
        const hit = await decodeQrFromImageData(full.data, full.width, full.height, inversion);
        if (hit) return hit;
        continue;
      }

      // One draw, several reads -- re-drawing per tile would cost a full
      // rescale each time.
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      const stepX = Math.floor(canvas.width / tiles);
      const stepY = Math.floor(canvas.height / tiles);
      const overlapX = Math.floor(stepX * 0.2);
      const overlapY = Math.floor(stepY * 0.2);
      for (let row = 0; row < tiles; row++) {
        for (let col = 0; col < tiles; col++) {
          if (Date.now() - startedAt > DECODE_DEADLINE_MS) return null;
          const sx = Math.max(0, col * stepX - overlapX);
          const sy = Math.max(0, row * stepY - overlapY);
          const sw = Math.min(canvas.width - sx, stepX + overlapX * 2);
          const sh = Math.min(canvas.height - sy, stepY + overlapY * 2);
          if (sw <= 0 || sh <= 0) continue;
          await yieldToPaint();
          const tile = ctx.getImageData(sx, sy, sw, sh);
          const hit = await decodeQrFromImageData(tile.data, tile.width, tile.height, inversion);
          if (hit) return hit;
        }
      }
    }
    return null;
  } finally {
    bitmap.close();
    // iOS Safari holds onto canvas backing stores far longer than the
    // element itself lives.
    canvas.width = canvas.height = 0;
  }
}
