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

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number
) {
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(test).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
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

  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.textFaint;
  ctx.font = "400 18px Inter, sans-serif";
  wrapText(
    ctx,
    "This is a lightweight on-chain completion record, not a tradeable token -- it can't be bought, sold, or " +
      "transferred. Anyone can independently confirm it by fetching this exact account on-chain.",
    W / 2,
    H - 120,
    1100,
    26
  );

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
