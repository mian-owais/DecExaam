import type { VercelRequest, VercelResponse } from "@vercel/node";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import { db } from "./_db.js";
import { students, type AccountRole } from "../src/db/schema.js";
import { parseWallet } from "./_ids.js";

const STUDENT_COOKIE = "decexam_student";
const TEACHER_COOKIE = "decexam_teacher";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days -- "remember this device" checked
const SHORT_SESSION_TTL_SECONDS = 60 * 60 * 24; // 1 day -- unchecked

function secret(): string {
  const s = process.env.AUTH_JWT_SECRET;
  if (!s) throw new Error("AUTH_JWT_SECRET is not configured");
  return s;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

function cookieHeader(name: string, value: string, maxAgeSeconds: number): string {
  const parts = [
    `${name}=${value}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
  ];
  return parts.join("; ");
}

export function setStudentSession(res: VercelResponse, studentId: string, remember = true): void {
  const ttl = remember ? SESSION_TTL_SECONDS : SHORT_SESSION_TTL_SECONDS;
  const token = jwt.sign({ sub: studentId }, secret(), { expiresIn: ttl });
  res.setHeader("Set-Cookie", cookieHeader(STUDENT_COOKIE, token, ttl));
}

export function clearStudentSession(res: VercelResponse): void {
  res.setHeader("Set-Cookie", cookieHeader(STUDENT_COOKIE, "", 0));
}

export function setTeacherSession(res: VercelResponse, wallet: string): void {
  // Lowercase, like every wallet this API stores (see api/_ids.ts): the
  // value in this token is what gets compared with `created_by_wallet` and
  // with the on-chain authority on every teacher request.
  const token = jwt.sign({ wallet: wallet.toLowerCase() }, secret(), { expiresIn: SESSION_TTL_SECONDS });
  res.setHeader("Set-Cookie", cookieHeader(TEACHER_COOKIE, token, SESSION_TTL_SECONDS));
}

function readCookie(req: VercelRequest, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const match = header.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return match ? match.slice(name.length + 1) : null;
}

/** Returns the logged-in student's id, or null if there's no valid session cookie. */
export function requireStudent(req: VercelRequest): string | null {
  const token = readCookie(req, STUDENT_COOKIE);
  if (!token) return null;
  try {
    // Algorithms pinned rather than left to the library's default set.
    // jsonwebtoken v9 already refuses `alg: none` when a secret is given,
    // and there is no asymmetric key here for an RS256/HS256 confusion,
    // so this is hardening rather than a live break -- but the cost of
    // naming the one algorithm we actually issue is a single argument.
    const payload = jwt.verify(token, secret(), { algorithms: ["HS256"] }) as { sub: string };
    return payload.sub;
  } catch {
    return null;
  }
}

/**
 * Returns the signed-in teacher's wallet address (lowercase `0x` + 40 hex),
 * or null. Set by api/auth/[action].ts's `wallet-session` action after a
 * signed wallet challenge (api/_walletAuth.ts).
 *
 * A token whose wallet is not an EVM address is treated as no session at
 * all. That is what a cookie issued before the move off Solana looks like
 * -- still correctly signed, still inside its seven days, but naming a
 * base58 key that can own nothing on this chain -- and "sign in again" is a
 * better answer for it than a 403 on every ownership check.
 */
export function requireTeacherWallet(req: VercelRequest): string | null {
  const token = readCookie(req, TEACHER_COOKIE);
  if (!token) return null;
  try {
    const payload = jwt.verify(token, secret(), { algorithms: ["HS256"] }) as { wallet?: unknown };
    return parseWallet(payload.wallet);
  } catch {
    return null;
  }
}

export type CallerAccount = { studentId: string; role: AccountRole };

/**
 * The signed-in student's id AND their current role, read fresh from
 * Postgres on every call -- never from the session JWT, which only ever
 * carries `{ sub: studentId }` (see setStudentSession above). A promotion
 * or demotion (api/auth/[action].ts's `promote`/`demote` actions) must
 * take effect on this account's very next request, not after it logs out
 * and back in, which is only possible if role is never cached in the
 * token itself.
 *
 * Shared by every route that needs to know "who is calling, and what can
 * they do" -- api/auth/[action].ts (role management), api/blog/[action].ts
 * (post authoring/publishing) and api/storage/[key].ts (featured-image
 * uploads) -- so the three can't drift into checking role three different
 * ways.
 */
export async function requireAccountRole(req: VercelRequest): Promise<CallerAccount | null> {
  const studentId = requireStudent(req);
  if (!studentId) return null;
  const [row] = await db().select({ role: students.role }).from(students).where(eq(students.id, studentId)).limit(1);
  if (!row) return null;
  return { studentId, role: row.role };
}
