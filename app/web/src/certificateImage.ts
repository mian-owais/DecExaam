/**
 * Renders a certificate to a downloadable PNG via the Canvas API -- no
 * html-to-image library needed since the layout is simple and fixed.
 * Colors are hardcoded to match the `--accent`/`--text`/etc. tokens in
 * App.css (canvas can't read CSS custom properties).
 */

export type CertificateImageData = {
  studentName: string;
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

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function renderCertificatePng(data: CertificateImageData): Promise<Blob> {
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
  ctx.fillText(scoreText, startX, 500);
  ctx.fillStyle = COLORS.textFaint;
  ctx.font = "600 48px Inter, sans-serif";
  ctx.fillText(totalText, startX + scoreW, 500);

  const pct = data.questionCount > 0 ? Math.round((data.score / data.questionCount) * 100) : 0;
  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.success;
  ctx.font = "650 26px Inter, sans-serif";
  ctx.fillText(`${pct}%`, W / 2, 560);

  const rows: [string, string][] = [
    ["Test session", data.sessionPda],
    ["Candidate", data.candidatePda],
    ["Issued", data.issuedAt.toLocaleString()],
  ];
  let rowY = 660;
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

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("canvas toBlob failed"))), "image/png");
  });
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
 * Embedding the certificate PDA in the PNG itself (rather than relying on
 * whatever page URL it was downloaded from) is what makes "upload this file
 * to verify it" possible -- the image is self-describing. Uses a standard
 * PNG tEXt chunk (see the PNG spec: a keyword, a null separator, then
 * Latin-1 text), inserted right before IEND. No image-processing library
 * needed -- PNG chunk framing is simple enough to hand-roll: [4-byte
 * length][4-byte type][data][4-byte CRC32 of type+data].
 */
const TEXT_KEYWORD = "decexam-certificate";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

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

function findChunkOffset(buf: Uint8Array, view: DataView, type: string): number {
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = view.getUint32(offset, false);
    const chunkType = String.fromCharCode(buf[offset + 4], buf[offset + 5], buf[offset + 6], buf[offset + 7]);
    if (chunkType === type) return offset;
    offset += 8 + len + 4;
  }
  return -1;
}

/** Returns a new PNG blob with `certificatePda` embedded as a tEXt chunk. */
export async function embedCertificatePda(pngBlob: Blob, certificatePda: string): Promise<Blob> {
  const buf = new Uint8Array(await pngBlob.arrayBuffer());
  const view = new DataView(buf.buffer);
  const iendOffset = findChunkOffset(buf, view, "IEND");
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
  return new Blob([result], { type: "image/png" });
}

/** Reads back the certificate PDA embedded by `embedCertificatePda`, or null if this isn't a DecExam certificate PNG. */
export async function extractCertificatePda(file: Blob): Promise<string | null> {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf.length < 8 || !PNG_SIGNATURE.every((b, i) => buf[i] === b)) return null;
  const view = new DataView(buf.buffer);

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
