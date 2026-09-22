import qrcode from "qrcode-generator";

/**
 * One QR encoder, two renderers.
 *
 * The certificate exists in two places that must not drift: the canvas
 * image a student downloads (certificateImage.ts) and the card they see
 * on screen (CertificatePage.tsx). Both draw from `qrMatrix` here --
 * canvas gets rectangles, the DOM gets one SVG path -- so a change to
 * the encoding can never land on one surface and miss the other.
 *
 * `qrcode-generator` is a deliberate choice over the `qrcode` package
 * already sitting in node_modules: that one arrives only as a wallet-
 * adapter sub-dependency (so it can vanish on any dependency bump) and
 * is Node-oriented, pulling in pngjs/yargs. This one has no dependencies
 * at all and ships an ESM build plus types.
 */

/** Error correction level M -- ~15% recovery, the usual choice for a printed code that may be scuffed or photocopied. */
const ERROR_CORRECTION = "M";

/** Row-major grid of modules: `true` is a dark module. Square, so `matrix.length` is also its width. */
export type QrMatrix = boolean[][];

export function qrMatrix(text: string): QrMatrix {
  // Type number 0 asks the library to pick the smallest version that
  // fits `text` at the correction level above, rather than us hardcoding
  // one that a longer URL would silently overflow.
  const qr = qrcode(0, ERROR_CORRECTION);
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const rows: QrMatrix = [];
  for (let row = 0; row < count; row++) {
    const cells: boolean[] = [];
    for (let col = 0; col < count; col++) cells.push(qr.isDark(row, col));
    rows.push(cells);
  }
  return rows;
}

/**
 * Draws `matrix` into a `size`x`size` box at (x, y), including the
 * 4-module quiet zone the QR spec requires -- without it, scanners
 * struggle against a busy or dark background.
 *
 * The module pitch is floored to a whole number of pixels and the block
 * re-centred in the box, rather than dividing the box exactly: at a
 * fractional pitch every module edge lands mid-pixel, the rasteriser
 * antialiases all four sides of all ~1700 modules, and the printed code
 * goes visibly soft -- which is the one thing a QR cannot afford, since
 * a scanner is thresholding those edges.
 */
export function drawQr(
  ctx: CanvasRenderingContext2D,
  matrix: QrMatrix,
  x: number,
  y: number,
  size: number,
  dark: string,
  light: string
): void {
  const QUIET = 4;
  const count = matrix.length;
  const module = Math.max(1, Math.floor(size / (count + QUIET * 2)));
  const block = module * count;
  const originX = Math.round(x + (size - block) / 2);
  const originY = Math.round(y + (size - block) / 2);

  ctx.fillStyle = light;
  ctx.fillRect(x, y, size, size);

  ctx.fillStyle = dark;
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (!matrix[row][col]) continue;
      ctx.fillRect(originX + col * module, originY + row * module, module, module);
    }
  }
}

/**
 * The same matrix as a single SVG path `d`, for the on-screen card.
 *
 * One path rather than one `<rect>` per module: a version-6 code is 41x41,
 * so ~800 dark modules would otherwise become ~800 DOM nodes on a page
 * that re-renders on every poll tick.
 *
 * Coordinates are in module units, so the consumer sets
 * `viewBox="0 0 <n> <n>"` with `qrViewBoxSize(matrix)` and scales with CSS.
 */
export function qrSvgPath(matrix: QrMatrix): string {
  const QUIET = 4;
  const parts: string[] = [];
  for (let row = 0; row < matrix.length; row++) {
    for (let col = 0; col < matrix.length; col++) {
      if (!matrix[row][col]) continue;
      parts.push(`M${col + QUIET} ${row + QUIET}h1v1h-1z`);
    }
  }
  return parts.join("");
}

/** Side length of the `viewBox` that `qrSvgPath` draws into, quiet zone included. */
export function qrViewBoxSize(matrix: QrMatrix): number {
  return matrix.length + 8;
}
