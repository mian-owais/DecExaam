/**
 * Renders a certificate to a downloadable image via the Canvas API -- no
 * html-to-image library needed since the layout is simple and fixed.
 * Colors are hardcoded to match the `--accent`/`--text`/etc. tokens in
 * App.css (canvas can't read CSS custom properties).
 */

import { formatDateTime } from "./grading";

export type CertificateImageData = {
  studentName: string;
  /**
   * The exam's on-chain `TestSession.name`. Optional because a
   * `Certificate` outlives its session -- `close_session` can remove the
   * TestSession account while the certificate remains valid and
   * verifiable -- so a certificate issued for a since-closed exam simply
   * omits the line rather than printing a placeholder.
   */
  testName?: string;
  rollNumber: number;
  score: number;
  questionCount: number;
  sessionPda: string;
  candidatePda: string;
  issuedAt: Date;
};

const COLORS = {
  bg: "#08090d",
  glow1: "rgba(109, 94, 248, 0.22)",
  glow2: "rgba(79, 140, 255, 0.16)",
  border: "rgba(255, 255, 255, 0.14)",
  accentBorder: "rgba(124, 108, 246, 0.4)",
  accent: "#7c6cf6",
  accent2: "#4f8cff",
  text: "#eef0f6",
  textFaint: "#666d82",
  success: "#3ddc97",
};

async function ensureFontsLoaded(): Promise<void> {
  await Promise.all([
    document.fonts.load("750 96px Inter"),
    document.fonts.load("750 64px Inter"),
    document.fonts.load("650 28px Inter"),
    document.fonts.load("600 48px Inter"),
    document.fonts.load("500 20px Inter"),
    document.fonts.load("600 20px 'JetBrains Mono'"),
  ]);
  await document.fonts.ready;
}

/**
 * Draws `text` centred at `cx`, shrinking the font until it fits within
 * `maxWidth` and ellipsising only if it still doesn't at `minPx`.
 *
 * Canvas has no equivalent of CSS overflow, so an over-long exam title
 * would otherwise run straight through the certificate's border and off
 * the edge of the image.
 */
function fillFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  y: number,
  maxWidth: number,
  weight: number,
  startPx: number,
  minPx: number
): void {
  let size = startPx;
  const setFont = () => (ctx.font = `${weight} ${size}px Inter, sans-serif`);
  setFont();
  while (size > minPx && ctx.measureText(text).width > maxWidth) {
    size -= 2;
    setFont();
  }
  let out = text;
  if (ctx.measureText(out).width > maxWidth) {
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
    out = `${out}…`;
  }
  ctx.fillText(out, cx, y);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

async function renderCertificateCanvas(data: CertificateImageData): Promise<HTMLCanvasElement> {
  await ensureFontsLoaded();

  const W = 1600;
  const H = 1100;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d context unavailable");

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, W, H);

  const glow1 = ctx.createRadialGradient(W * 0.1, 0, 0, W * 0.1, 0, 700);
  glow1.addColorStop(0, COLORS.glow1);
  glow1.addColorStop(1, "transparent");
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, W, H);

  const glow2 = ctx.createRadialGradient(W, 0, 0, W, 0, 650);
  glow2.addColorStop(0, COLORS.glow2);
  glow2.addColorStop(1, "transparent");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = COLORS.accentBorder;
  ctx.lineWidth = 2;
  roundRect(ctx, 40, 40, W - 80, H - 80, 24);
  ctx.stroke();

  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  roundRect(ctx, 64, 64, W - 128, H - 128, 16);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = COLORS.accent2;
  ctx.font = "650 28px Inter, sans-serif";
  ctx.fillText("DecExam", W / 2, 150);

  ctx.fillStyle = COLORS.accent2;
  ctx.font = "650 22px Inter, sans-serif";
  ctx.fillText("C E R T I F I C A T E   O F   C O M P L E T I O N", W / 2, 220);

  ctx.fillStyle = COLORS.text;
  ctx.font = "750 64px Inter, sans-serif";
  ctx.fillText(data.studentName, W / 2, 320);

  ctx.fillStyle = COLORS.textFaint;
  ctx.font = "500 24px Inter, sans-serif";
  ctx.fillText(`Roll No. ${data.rollNumber}`, W / 2, 365);

  /*
   * The exam this certifies. Without it the document named a person, a
   * score and two pubkeys but never the thing they had actually passed --
   * unreadable as a credential without looking the session up on-chain.
   *
   * Everything below shifts down by `titleBlock` to make room, so a
   * certificate with no recoverable exam name (see `testName`) still
   * renders in exactly the original layout rather than leaving a hole.
   */
  const testName = data.testName?.trim();
  const titleBlock = testName ? 80 : 0;
  if (testName) {
    ctx.fillStyle = COLORS.textFaint;
    ctx.font = "500 20px Inter, sans-serif";
    ctx.fillText("has successfully completed", W / 2, 415);

    ctx.fillStyle = COLORS.text;
    fillFittedText(ctx, testName, W / 2, 462, W - 320, 750, 40, 24);
  }

  const scoreText = `${data.score}`;
  const totalText = `/${data.questionCount}`;
  ctx.font = "750 96px Inter, sans-serif";
  const scoreW = ctx.measureText(scoreText).width;
  ctx.font = "600 48px Inter, sans-serif";
  const totalW = ctx.measureText(totalText).width;
  const startX = W / 2 - (scoreW + totalW) / 2;

  const scoreGrad = ctx.createLinearGradient(startX, 0, startX + scoreW + totalW, 0);
  scoreGrad.addColorStop(0, COLORS.accent);
  scoreGrad.addColorStop(1, COLORS.accent2);

  ctx.textAlign = "left";
  ctx.fillStyle = scoreGrad;
  ctx.font = "750 96px Inter, sans-serif";
  ctx.fillText(scoreText, startX, 500 + titleBlock);
  ctx.fillStyle = COLORS.textFaint;
  ctx.font = "600 48px Inter, sans-serif";
  ctx.fillText(totalText, startX + scoreW, 500 + titleBlock);

  const pct = data.questionCount > 0 ? Math.round((data.score / data.questionCount) * 100) : 0;
  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.success;
  ctx.font = "650 26px Inter, sans-serif";
  ctx.fillText(`${pct}%`, W / 2, 560 + titleBlock);

  const rows: [string, string][] = [
    ["Test session", data.sessionPda],
    ["Candidate", data.candidatePda],
    // Same formatter as the on-screen certificate, so the file and its
    // preview never print the date differently.
    ["Issued", formatDateTime(data.issuedAt)],
  ];
  let rowY = 660 + titleBlock;
  const rowLabelX = W / 2 - 460;
  const rowValueX = W / 2 - 190;
  for (const [k, v] of rows) {
    ctx.textAlign = "left";
    ctx.fillStyle = COLORS.textFaint;
    ctx.font = "500 20px Inter, sans-serif";
    ctx.fillText(k, rowLabelX, rowY);
    ctx.fillStyle = COLORS.text;
    ctx.font = "600 20px 'JetBrains Mono', monospace";
    ctx.fillText(v, rowValueX, rowY);
    rowY += 44;
  }

  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(W / 2 - 220, H - 160);
  ctx.lineTo(W / 2 + 220, H - 160);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.accent2;
  ctx.font = "650 24px Inter, sans-serif";
  ctx.fillText("DecExam", W / 2, H - 115);

  ctx.fillStyle = COLORS.textFaint;
  ctx.font = "400 18px Inter, sans-serif";
  ctx.fillText("Decentralized exams, verified on-chain.", W / 2, H - 85);

  return canvas;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("canvas toBlob failed"))), type, quality);
  });
}

export async function renderCertificatePng(data: CertificateImageData): Promise<Blob> {
  const canvas = await renderCertificateCanvas(data);
  return canvasToBlob(canvas, "image/png");
}

/** Same layout as the PNG, re-encoded as JPEG -- lossy, but ~5-10x smaller and easier to email/attach. */
export async function renderCertificateJpeg(data: CertificateImageData, quality = 0.92): Promise<Blob> {
  const canvas = await renderCertificateCanvas(data);
  return canvasToBlob(canvas, "image/jpeg", quality);
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Embedding the certificate PDA in the image file itself (rather than
 * relying on whatever page URL it was downloaded from) is what makes
 * "upload this file to verify it" possible -- the image is self-describing.
 * Supports both formats this app can generate:
 *  - PNG: a standard tEXt chunk (keyword + null separator + Latin-1 text),
 *    inserted right before IEND.
 *  - JPEG: a standard COM (comment) marker segment, inserted right before
 *    the SOS (start-of-scan) marker -- anywhere before SOS is valid per the
 *    JPEG spec, and COM segments are ignored by every decoder that doesn't
 *    recognize them.
 * Both are simple enough to hand-roll without an image-processing library.
 */
const TEXT_KEYWORD = "decexam-certificate";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_COM_PREFIX = "decexam-certificate:";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function isPng(buf: Uint8Array): boolean {
  return buf.length >= 8 && PNG_SIGNATURE.every((b, i) => buf[i] === b);
}

function isJpeg(buf: Uint8Array): boolean {
  return buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8;
}

function findPngChunkOffset(buf: Uint8Array, view: DataView, type: string): number {
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = view.getUint32(offset, false);
    const chunkType = String.fromCharCode(buf[offset + 4], buf[offset + 5], buf[offset + 6], buf[offset + 7]);
    if (chunkType === type) return offset;
    offset += 8 + len + 4;
  }
  return -1;
}

function embedPng(buf: Uint8Array, certificatePda: string): Uint8Array {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const iendOffset = findPngChunkOffset(buf, view, "IEND");
  if (iendOffset === -1) throw new Error("not a valid PNG (no IEND chunk)");

  const keywordBytes = new TextEncoder().encode(TEXT_KEYWORD);
  const textBytes = new TextEncoder().encode(certificatePda);
  const data = new Uint8Array(keywordBytes.length + 1 + textBytes.length);
  data.set(keywordBytes, 0);
  data.set(textBytes, keywordBytes.length + 1);

  const typeBytes = new TextEncoder().encode("tEXt");
  const crcInput = new Uint8Array(typeBytes.length + data.length);
  crcInput.set(typeBytes, 0);
  crcInput.set(data, typeBytes.length);
  const crc = crc32(crcInput);

  const chunk = new Uint8Array(8 + data.length + 4);
  const chunkView = new DataView(chunk.buffer);
  chunkView.setUint32(0, data.length, false);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  chunkView.setUint32(8 + data.length, crc, false);

  const result = new Uint8Array(buf.length + chunk.length);
  result.set(buf.subarray(0, iendOffset), 0);
  result.set(chunk, iendOffset);
  result.set(buf.subarray(iendOffset), iendOffset + chunk.length);
  return result;
}

/** Walks JPEG marker segments from just after SOI, stopping at SOS/EOI (where the entropy-coded scan data begins). */
function findJpegInsertionOffset(buf: Uint8Array, view: DataView): number {
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) break; // stray SOI/EOI
    if (marker === 0xda) return offset; // SOS -- insert right before this
    const len = view.getUint16(offset + 2, false);
    offset += 2 + len;
  }
  return offset;
}

function embedJpeg(buf: Uint8Array, certificatePda: string): Uint8Array {
  if (!isJpeg(buf)) throw new Error("not a valid JPEG (no SOI marker)");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const insertAt = findJpegInsertionOffset(buf, view);

  const payload = new TextEncoder().encode(`${JPEG_COM_PREFIX}${certificatePda}`);
  const segment = new Uint8Array(4 + payload.length);
  const segmentView = new DataView(segment.buffer);
  segment[0] = 0xff;
  segment[1] = 0xfe; // COM marker
  segmentView.setUint16(2, payload.length + 2, false); // length field includes itself, not the marker
  segment.set(payload, 4);

  const result = new Uint8Array(buf.length + segment.length);
  result.set(buf.subarray(0, insertAt), 0);
  result.set(segment, insertAt);
  result.set(buf.subarray(insertAt), insertAt + segment.length);
  return result;
}

/** Returns a new image blob (same format as the input) with `certificatePda` embedded. Supports PNG and JPEG. */
export async function embedCertificatePda(imageBlob: Blob, certificatePda: string): Promise<Blob> {
  const buf = new Uint8Array(await imageBlob.arrayBuffer());
  if (isPng(buf)) return new Blob([embedPng(buf, certificatePda) as BlobPart], { type: "image/png" });
  if (isJpeg(buf)) return new Blob([embedJpeg(buf, certificatePda) as BlobPart], { type: "image/jpeg" });
  throw new Error("unsupported image format (expected PNG or JPEG)");
}

function extractFromPng(buf: Uint8Array): string | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(buf[offset + 4], buf[offset + 5], buf[offset + 6], buf[offset + 7]);
    const dataStart = offset + 8;
    if (type === "tEXt") {
      const data = buf.subarray(dataStart, dataStart + len);
      const nullIndex = data.indexOf(0);
      if (nullIndex !== -1 && new TextDecoder().decode(data.subarray(0, nullIndex)) === TEXT_KEYWORD) {
        return new TextDecoder().decode(data.subarray(nullIndex + 1));
      }
    }
    if (type === "IEND") break;
    offset = dataStart + len + 4;
  }
  return null;
}

function extractFromJpeg(buf: Uint8Array): string | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    if (marker === 0xda || marker === 0xd9) break; // SOS/EOI -- no more marker segments beyond this
    const len = view.getUint16(offset + 2, false);
    if (marker === 0xfe) {
      const payload = buf.subarray(offset + 4, offset + 2 + len);
      const text = new TextDecoder().decode(payload);
      if (text.startsWith(JPEG_COM_PREFIX)) return text.slice(JPEG_COM_PREFIX.length);
    }
    offset += 2 + len;
  }
  return null;
}

/** Reads back the certificate PDA embedded by `embedCertificatePda`, or null if this isn't a DecExam certificate (PNG or JPEG). */
export async function extractCertificatePda(file: Blob): Promise<string | null> {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (isPng(buf)) return extractFromPng(buf);
  if (isJpeg(buf)) return extractFromJpeg(buf);
  return null;
}
