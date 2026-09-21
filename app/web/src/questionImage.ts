/**
 * A question's optional prompt image -- embedded as a base64 `data:` URI
 * directly inside the encrypted question paper (see questionTypes.ts's
 * `Question.imageDataUri` doc comment for why it lives there rather than
 * in the app's separate, public image store).
 *
 * Because every image rides inside the SAME ciphertext blob that
 * storage.ts uploads in one PUT, and that PUT lands on api/storage/[key].ts
 * -- held under Vercel's 4.5MB serverless request-body limit (see that
 * file's own MAX_IMAGE_BYTES comment) -- both a per-image cap and a
 * cumulative cap across the whole paper are needed, not just one.
 */

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** Per-file cap on the original upload, before base64 encoding. */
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

function toDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("couldn't read that file"));
    reader.readAsDataURL(file);
  });
}

/**
 * Type, per-file size, then the cumulative budget across every OTHER
 * question's image in this paper (`otherImageBytes`, the caller's sum of
 * every other draft's `imageDataUri.length`). Returns an error message,
 * or undefined if the file is fine.
 */
function validateQuestionImageFile(file: File, otherImageBytes: number): string | undefined {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    return "Please choose a PNG, JPEG, WebP, or GIF image.";
  }
  if (file.size > MAX_QUESTION_IMAGE_BYTES) {
    return `Image is too large (max ${Math.round(MAX_QUESTION_IMAGE_BYTES / 1024)}KB).`;
  }
  // Base64 inflates the raw file by roughly 4/3 -- checked against the
  // same budget `otherImageBytes` is measured in (the encoded string
  // length), so a close call is judged by what actually ships, not the
  // smaller pre-encoding file size.
  const estimatedEncodedBytes = Math.ceil(file.size * 1.37);
  if (otherImageBytes + estimatedEncodedBytes > MAX_TOTAL_QUESTION_IMAGE_BYTES) {
    const remainingKb = Math.max(0, Math.round((MAX_TOTAL_QUESTION_IMAGE_BYTES - otherImageBytes) / 1024));
    return `This test's images would add up to too much data (max ${Math.round(MAX_TOTAL_QUESTION_IMAGE_BYTES / 1024 / 1024)}MB total across all questions -- about ${remainingKb}KB of room left). Use a smaller image, or remove one from another question.`;
  }
  return undefined;
}

/** Validates, then reads `file` as a base64 `data:` URI. Throws with a user-facing message on either failure. */
export async function readQuestionImage(file: File, otherImageBytes: number): Promise<string> {
  const validationError = validateQuestionImageFile(file, otherImageBytes);
  if (validationError) throw new Error(validationError);
  return toDataUri(file);
}

/** Sum of every OTHER question's image size (in encoded-string bytes), for the cumulative budget check above. */
export function totalOtherImageBytes(imageDataUris: (string | undefined)[], excludeIndex: number): number {
  return imageDataUris.reduce((sum, uri, i) => (i === excludeIndex || !uri ? sum : sum + uri.length), 0);
}
