/**
 * Renders a certificate to a downloadable image via the Canvas API -- no
 * html-to-image library needed since the layout is fixed.
 *
 * The design is a formal academic document: parchment ground, ruled gold
 * frame, serif display type, an impressed seal and a signature line. It
 * deliberately mirrors the on-screen card in CertificatePage.tsx /
 * App.css's `.certificate*` rules -- a student should download the thing
 * they just looked at. The two drifted badly once before (this file drew
 * a near-black card long after the app itself went light), so COLORS
 * below is a literal transcription of App.css's `:root` tokens. Canvas
 * can't read CSS custom properties, so if those tokens move, these must
 * be moved by hand to match.
 */

import { formatDateTime } from "./grading";
import { drawQr, qrMatrix } from "./qrCode";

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
  /** What to print -- a creator-chosen label (rollLabels.ts) if one was set for this roll number, otherwise `String(rollNumber)`. Falls back to `rollNumber` itself when omitted. */
  displayRoll?: string;
  score: number;
  questionCount: number;
  sessionPda: string;
  candidatePda: string;
  issuedAt: Date;
  /**
   * The test creator's white-label branding (creators.brandName/
   * brandLogoUri via fetchCreatorBrand in creatorApi.ts). Both optional;
   * either or both absent falls back to the plain "DecExam" header this
   * module has always drawn. `brandLogoUrl` is a resolved, loadable URL
   * (CertificatePage.tsx does the store:// -> URL conversion via
   * brandLogo.ts's brandLogoUrl) -- this module stays free of any
   * storage-path knowledge, matching every other field here.
   */
  brandName?: string | null;
  brandLogoUrl?: string | null;
  /**
   * Letter grade and its band label (grading.ts's `gradeFor`), resolved
   * by the caller so this module owns no grading policy. Optional: a
   * certificate renders without the grade cell if it isn't supplied.
   */
  grade?: { grade: string; label: string } | null;
  /**
   * Absolute URL this certificate's QR code points at. Built by the
   * caller (CertificatePage.tsx) because it needs `window.location`,
   * which this module deliberately stays free of -- same reasoning as
   * `brandLogoUrl` already being a resolved URL rather than a store://
   * path. Omitted means no QR block is drawn.
   */
  verifyUrl?: string | null;
};

/** Transcribed from App.css's `:root` -- see this file's header comment. */
const COLORS = {
  parchment: "#faf7f0",
  surface: "#ffffff",
  border: "#dcd6c8",
  borderStrong: "#c4baab",
  text: "#121b2b",
  textMuted: "#3d4a60",
  textFaint: "#6c7c93",
  accent: "#e0b354",
  accent2: "#c49942",
  /* Gold dark enough to set text in -- accent/accent2 measure 1.8:1 and
     2.5:1 on this parchment, failing even the 3:1 large-text floor. Gold
     is for rules, fills and the seal ring; this is for gold lettering. */
  accentInk: "#8a6a20",
  accentSoft: "rgba(224, 179, 84, 0.13)",
  accentBorder: "rgba(224, 179, 84, 0.45)",
};

const SERIF = "'Playfair Display', Georgia, serif";
const SANS = "Inter, sans-serif";
const MONO = "'JetBrains Mono', monospace";

/**
 * Every face/weight the layout below draws, awaited before the first
 * stroke.
 *
 * Canvas silently falls back to a generic family for a font the document
 * hasn't finished loading, and since the layout centres text off
 * `measureText`, a fallback doesn't just look wrong -- it shifts
 * positions. Playfair is self-hosted (see App.css's @font-face) so the
 * downloaded file is identical everywhere; Inter and JetBrains Mono still
 * come from Google Fonts, so on a cold, offline load those two can still
 * fall back.
 *
 * Keep this list in step with the draw calls: adding a weight below
 * without adding it here is the classic way to reintroduce that bug.
 */
async function ensureFontsLoaded(): Promise<void> {
  await Promise.all([
    document.fonts.load("700 96px 'Playfair Display'"),
    document.fonts.load("700 56px 'Playfair Display'"),
    document.fonts.load("700 52px 'Playfair Display'"),
    document.fonts.load("600 38px 'Playfair Display'"),
    document.fonts.load("italic 400 34px 'Playfair Display'"),
    document.fonts.load("italic 400 30px 'Playfair Display'"),
    document.fonts.load("600 26px Inter"),
    document.fonts.load("600 22px Inter"),
    document.fonts.load("500 28px Inter"),
    document.fonts.load("500 21px Inter"),
    document.fonts.load("400 20px Inter"),
    document.fonts.load("500 22px 'JetBrains Mono'"),
  ]);
  await document.fonts.ready;
}

/**
 * Loads a creator's brand logo as an ImageBitmap, or null on any failure
 * -- never throws, because a broken or slow logo must degrade to the
 * plain text header, not cost the candidate their certificate entirely.
 *
 * MUST go through fetch -> Blob -> createImageBitmap, not `new Image()` +
 * drawImage. In production this URL 302-redirects to a different-origin
 * Vercel Blob host (see api/storage/[key].ts's GET handler) -- drawing a
 * cross-origin `<img>` onto a canvas taints it, and every later
 * `canvas.toBlob()` call (canvasToBlob below) then throws SecurityError,
 * which would silently break EVERY certificate download, not just
 * branded ones, since the same canvas keeps drawing after this point. An
 * ImageBitmap decoded from an in-memory Blob has no origin of its own, so
 * it cannot taint the canvas no matter which host the bytes came from.
 * This exact fetch-the-redirect approach is already proven in production
 * by storage.ts's own HttpStorage.get(), which every student relies on to
 * load the encrypted question paper.
 *
 * The 6s timeout matters as much as the try/catch: without it, a stalled
 * or unreachable blob host would leave the caller's "Rendering..." button
 * disabled indefinitely with no visible error.
 */
async function loadLogoBitmap(url: string | null | undefined): Promise<ImageBitmap | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    return await createImageBitmap(await res.blob());
  } catch {
    return null;
  }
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
  minPx: number,
  family: string = SANS,
  style: string = ""
): void {
  let size = startPx;
  const setFont = () => (ctx.font = `${style} ${weight} ${size}px ${family}`.trim());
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

/* ---------------------------------------------------------------------- */
/* Layout                                                                  */
/* ---------------------------------------------------------------------- */

/**
 * A4 landscape at ~188dpi. The ratio (1.4139) is A4's (1.4142) to within
 * a rounding error, so the file prints edge-to-edge on the paper a
 * certificate actually gets printed on -- the previous 1600x1100 was
 * neither A4 nor letter, and printed at ~137dpi.
 */
const W = 2200;
const H = 1556;
const CX = W / 2;

/** Widest any centred text may run before `fillFittedText` shrinks it. */
const CONTENT_W = 1640;

/** Draws a hairline rule centred on `cx`. */
function rule(ctx: CanvasRenderingContext2D, cx: number, y: number, width: number, color: string, lineWidth = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(cx - width / 2, y);
  ctx.lineTo(cx + width / 2, y);
  ctx.stroke();
}

/**
 * Letter-spaced small caps, drawn a glyph at a time.
 *
 * Canvas has no `letterSpacing` in Safari, and the previous code faked it
 * by putting literal spaces inside the string -- which makes the text
 * unselectable-looking, breaks `measureText`-based centring, and bakes the
 * spacing into the copy itself.
 */
function fillTracked(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, tracking: number) {
  const chars = [...text];
  const total = chars.reduce((sum, c) => sum + ctx.measureText(c).width + tracking, 0) - tracking;
  // Each glyph is placed by its left edge. Leaving the caller's
  // `textAlign = "center"` in force would centre every glyph on its own
  // advance point instead, which pulls narrow letters away from their
  // neighbours -- "CERTIFICATE" rendered as "CERT IF ICATE".
  const previousAlign = ctx.textAlign;
  ctx.textAlign = "left";
  let x = cx - total / 2;
  for (const c of chars) {
    ctx.fillText(c, x, y);
    x += ctx.measureText(c).width + tracking;
  }
  ctx.textAlign = previousAlign;
}

/**
 * The impressed seal: concentric gold rings with a scalloped rosette
 * edge, "VERIFIED" over "ON-CHAIN" inside. Drawn procedurally rather than
 * shipped as an asset so it scales with the canvas and needs no second
 * network fetch (which, for a cross-origin image, would also taint the
 * canvas -- see loadLogoBitmap's comment).
 */
function drawSeal(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  const POINTS = 24;
  ctx.beginPath();
  for (let i = 0; i < POINTS * 2; i++) {
    const angle = (Math.PI * i) / POINTS - Math.PI / 2;
    const radius = i % 2 === 0 ? r : r * 0.93;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = COLORS.accentSoft;
  ctx.fill();
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.78, 0, Math.PI * 2);
  ctx.strokeStyle = COLORS.accent2;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.accentInk;
  ctx.font = `600 ${Math.round(r * 0.19)}px ${SANS}`;
  fillTracked(ctx, "VERIFIED", cx, cy - r * 0.02, r * 0.028);
  ctx.font = `600 ${Math.round(r * 0.15)}px ${SANS}`;
  fillTracked(ctx, "ON-CHAIN", cx, cy + r * 0.3, r * 0.025);
}

/** A ruled line with a caption beneath and an optional value under that -- the signature/date blocks. */
function drawRuledField(
  ctx: CanvasRenderingContext2D,
  cx: number,
  y: number,
  width: number,
  caption: string,
  value: string | null
) {
  rule(ctx, cx, y, width, COLORS.borderStrong, 1.5);
  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.textFaint;
  ctx.font = `600 22px ${SANS}`;
  fillTracked(ctx, caption.toUpperCase(), cx, y + 40, 2.2);
  if (value) {
    ctx.fillStyle = COLORS.textMuted;
    fillFittedText(ctx, value, cx, y + 80, width, 600, 26, 16, SERIF);
  }
}

async function renderCertificateCanvas(data: CertificateImageData): Promise<HTMLCanvasElement> {
  const [, logo] = await Promise.all([ensureFontsLoaded(), loadLogoBitmap(data.brandLogoUrl)]);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d context unavailable");

  /* --- Ground: flat parchment ---
     Deliberately flat. A canvas-wide radial vignette was tried and both
     looked wrong (a grey stain rather than aged paper) and cost ~2MB of
     dithered gradient noise in the PNG -- flat colour with hard-edged
     text is PNG's best case, and this file is something people keep. */
  ctx.fillStyle = COLORS.parchment;
  ctx.fillRect(0, 0, W, H);

  /* --- Frame: heavy gold rule plus an inner hairline --- */
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 3;
  roundRect(ctx, 56, 56, W - 112, H - 112, 10);
  ctx.stroke();

  ctx.strokeStyle = COLORS.accentBorder;
  ctx.lineWidth = 1.5;
  roundRect(ctx, 78, 78, W - 156, H - 156, 6);
  ctx.stroke();

  // Corner ornaments: a short right-angle tick inside each corner of the
  // inner rule, the cheapest way to read as "engraved" rather than "box".
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 2;
  const ORN = 34;
  for (const [x, y, dx, dy] of [
    [104, 104, 1, 1],
    [W - 104, 104, -1, 1],
    [104, H - 104, 1, -1],
    [W - 104, H - 104, -1, -1],
  ]) {
    ctx.beginPath();
    ctx.moveTo(x + dx * ORN, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + dy * ORN);
    ctx.stroke();
  }

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "center";

  /* --- Letterhead: brand logo on a white chip, beside the brand name --- */
  const brandName = data.brandName?.trim() || "DecExam";
  const CHIP_H = 92;
  const CHIP_PAD = 14;
  const chipCenterY = 176;
  if (logo) {
    const innerH = CHIP_H - CHIP_PAD * 2;
    const innerW = Math.min(300, (innerH * logo.width) / logo.height);
    const chipW = innerW + CHIP_PAD * 2;

    ctx.font = `600 38px ${SERIF}`;
    const nameW = Math.min(ctx.measureText(brandName).width, 760);
    const GAP = 26;
    const totalW = chipW + GAP + nameW;
    const x0 = CX - totalW / 2;

    // The chip exists so a white or very light logo -- which a creator
    // can legitimately upload, since it has to work on dark surfaces
    // elsewhere -- doesn't vanish into the parchment.
    ctx.fillStyle = COLORS.surface;
    roundRect(ctx, x0, chipCenterY - CHIP_H / 2, chipW, CHIP_H, 12);
    ctx.fill();
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.drawImage(logo, x0 + CHIP_PAD, chipCenterY - innerH / 2, innerW, innerH);

    ctx.textAlign = "left";
    ctx.fillStyle = COLORS.text;
    fillFittedText(ctx, brandName, x0 + chipW + GAP, chipCenterY + 13, nameW, 600, 38, 22, SERIF);
    ctx.textAlign = "center";
    logo.close();
  } else {
    ctx.fillStyle = COLORS.text;
    fillFittedText(ctx, brandName, CX, chipCenterY + 13, CONTENT_W, 600, 38, 24, SERIF);
  }

  /* --- Title --- */
  ctx.fillStyle = COLORS.accentInk;
  ctx.font = `600 26px ${SANS}`;
  fillTracked(ctx, "CERTIFICATE OF COMPLETION", CX, 288, 7);
  rule(ctx, CX, 316, 340, COLORS.accent, 2);

  /* --- Recipient --- */
  const testName = data.testName?.trim();

  ctx.fillStyle = COLORS.textFaint;
  ctx.font = `italic 400 34px ${SERIF}`;
  ctx.fillText("This is to certify that", CX, 392);

  ctx.fillStyle = COLORS.text;
  fillFittedText(ctx, data.studentName, CX, 486, CONTENT_W, 700, 96, 46, SERIF);
  rule(ctx, CX, 518, 1280, COLORS.border, 1.5);

  ctx.fillStyle = COLORS.textMuted;
  ctx.font = `500 28px ${SANS}`;
  ctx.fillText(`Roll No. ${data.displayRoll ?? data.rollNumber}`, CX, 562);

  /* --- Exam clause ---
     A fixed slot that always renders something, so every coordinate below
     it is a constant. A certificate outlives its session (close_session
     removes the TestSession account), so the exam's name is genuinely
     optional -- and simply omitting these lines left a visible hole
     above the result panel. The fallback stays grammatical with the roll
     line above it, and "below" is honest: the session pubkey in the
     verification block IS the exam's identity. */
  if (testName) {
    ctx.fillStyle = COLORS.textFaint;
    ctx.font = `italic 400 30px ${SERIF}`;
    ctx.fillText("has successfully completed", CX, 628);

    ctx.fillStyle = COLORS.text;
    fillFittedText(ctx, testName, CX, 694, CONTENT_W, 700, 56, 32, SERIF);
  } else {
    ctx.fillStyle = COLORS.textFaint;
    fillFittedText(ctx, "has successfully completed the examination recorded below", CX, 668, 1400, 400, 38, 26, SERIF, "italic");
  }

  /* --- Result panel: score / percentage / grade --- */
  const percent = data.questionCount > 0 ? Math.round((data.score / data.questionCount) * 100) : 0;
  const cells: [string, string, string | null][] = [
    ["Score", `${data.score}/${data.questionCount}`, null],
    ["Percentage", `${percent}%`, null],
  ];
  if (data.grade) cells.push(["Grade", data.grade.grade, data.grade.label]);

  const PANEL_W = data.grade ? 1180 : 800;
  const PANEL_H = 152;
  const panelY = 748;
  ctx.fillStyle = COLORS.accentSoft;
  roundRect(ctx, CX - PANEL_W / 2, panelY, PANEL_W, PANEL_H, 14);
  ctx.fill();
  ctx.strokeStyle = COLORS.accentBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const cellW = PANEL_W / cells.length;
  cells.forEach(([label, value, sub], i) => {
    const cellCx = CX - PANEL_W / 2 + cellW * (i + 0.5);
    if (i > 0) {
      ctx.strokeStyle = COLORS.accentBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(CX - PANEL_W / 2 + cellW * i, panelY + 26);
      ctx.lineTo(CX - PANEL_W / 2 + cellW * i, panelY + PANEL_H - 26);
      ctx.stroke();
    }
    ctx.fillStyle = COLORS.textFaint;
    ctx.font = `600 22px ${SANS}`;
    fillTracked(ctx, label.toUpperCase(), cellCx, panelY + 52, 2.4);

    ctx.fillStyle = label === "Grade" ? COLORS.accentInk : COLORS.text;
    fillFittedText(ctx, value, cellCx, panelY + 114, cellW - 48, 700, 52, 30, SERIF);
    if (sub) {
      ctx.fillStyle = COLORS.textFaint;
      ctx.font = `400 20px ${SANS}`;
      ctx.fillText(sub, cellCx, panelY + 140);
    }
  });

  /* --- Verification: full pubkeys, unabridged.
     The on-screen card truncates these behind a copy button; the file
     must not, because the file is the artifact someone verifies against
     the chain without this app in front of them. --- */
  const VERIFY_X = 250;
  ctx.textAlign = "left";
  ctx.fillStyle = COLORS.accentInk;
  ctx.font = `600 22px ${SANS}`;
  fillTracked(ctx, "VERIFICATION", VERIFY_X + 76, 1002, 2.4);

  const verifyRows: [string, string][] = [
    ["Test session", data.sessionPda],
    ["Candidate", data.candidatePda],
  ];
  let vy = 1056;
  for (const [label, value] of verifyRows) {
    ctx.fillStyle = COLORS.textFaint;
    ctx.font = `500 21px ${SANS}`;
    ctx.fillText(label, VERIFY_X, vy);
    ctx.fillStyle = COLORS.text;
    ctx.font = `500 22px ${MONO}`;
    ctx.fillText(value, VERIFY_X, vy + 32);
    vy += 88;
  }

  /* --- QR --- */
  if (data.verifyUrl) {
    const QR_SIZE = 226;
    const qrX = W - 250 - QR_SIZE;
    const qrY = 968;
    drawQr(ctx, qrMatrix(data.verifyUrl), qrX, qrY, QR_SIZE, COLORS.text, COLORS.surface);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(qrX, qrY, QR_SIZE, QR_SIZE);

    ctx.textAlign = "center";
    ctx.fillStyle = COLORS.textFaint;
    ctx.font = `400 20px ${SANS}`;
    ctx.fillText("Scan to verify", qrX + QR_SIZE / 2, qrY + QR_SIZE + 34);
  }

  /* --- Attestation: signature, seal, date --- */
  drawSeal(ctx, CX, 1288, 82);
  drawRuledField(ctx, 540, 1302, 480, "Authorised Signatory", data.brandName?.trim() || "DecExam");
  drawRuledField(ctx, W - 540, 1302, 480, "Date of Issue", formatDateTime(data.issuedAt));

  /* --- Footer --- */
  rule(ctx, CX, 1424, 1500, COLORS.border, 1);
  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.textFaint;
  ctx.font = `400 20px ${SANS}`;
  ctx.fillText("Issued and verified on the Solana blockchain · DecExam", CX, 1462);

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

/**
 * Same layout as the PNG, re-encoded as JPEG, for the places that still
 * refuse a PNG attachment.
 *
 * The old "~5-10x smaller" claim held for the previous dark, heavily
 * -gradiented design and no longer does: measured on this one, PNG is
 * ~289KB against JPEG's ~258KB, so JPEG saves roughly a tenth rather
 * than an order of magnitude. Flat parchment with hard-edged text is
 * close to PNG's best case, and JPEG additionally rings around the QR's
 * high-contrast edges. Prefer the PNG; this exists for the places that
 * still refuse one.
 */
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
