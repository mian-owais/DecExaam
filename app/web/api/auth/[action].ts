import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, eq, or, ilike } from "drizzle-orm";
import { db } from "../_db.js";
import { students, ACCOUNT_ROLES, type AccountRole } from "../../src/db/schema.js";
import { encryptId, idLookupHash, decryptId } from "../_crypto.js";
import {
  clearStudentSession,
  hashPassword,
  requireAccountRole,
  requireStudent,
  setStudentSession,
  setTeacherSession,
  verifyPassword,
} from "../_auth.js";
import { verifyWalletSignature } from "../_walletAuth.js";
import { normalizeId, validateEmail, validateIdNumber, validateMobile, validatePassword, type IdType } from "../../src/idFormat.js";

/**
 * All student/teacher auth endpoints collapsed into one Vercel Function
 * (dispatched on the `action` path segment) -- the Hobby plan caps a
 * deployment at 12 Serverless Functions total, and this app needs that
 * headroom for its actual data endpoints (api/tests, api/requests,
 * api/students), not five near-identical auth routes.
 */

type RegisterBody = {
  fullName?: string; guardianName?: string; countryResidence?: string;
  idType?: IdType; idNumber?: string; email?: string; mobile?: string;
  institution?: string; password?: string;
};

const REQUIRED_STRING_FIELDS: (keyof RegisterBody)[] = [
  "fullName", "guardianName", "countryResidence", "institution",
];

async function handleRegister(req: VercelRequest, res: VercelResponse) {
  const body = (req.body ?? {}) as RegisterBody;

  for (const field of REQUIRED_STRING_FIELDS) {
    if (!body[field] || !String(body[field]).trim()) {
      res.status(400).json({ error: `${field} is required` });
      return;
    }
  }

  const idType = body.idType;
  if (idType !== "cnic" && idType !== "passport" && idType !== "national_id" && idType !== "other") {
    res.status(400).json({ error: "invalid identification type" });
    return;
  }

  const idCheck = validateIdNumber(idType, body.idNumber ?? "");
  if (!idCheck.valid) return void res.status(400).json({ error: idCheck.message });
  const emailCheck = validateEmail(body.email ?? "");
  if (!emailCheck.valid) return void res.status(400).json({ error: emailCheck.message });
  const mobileCheck = validateMobile(body.mobile ?? "");
  if (!mobileCheck.valid) return void res.status(400).json({ error: mobileCheck.message });
  const passwordCheck = validatePassword(body.password ?? "");
  if (!passwordCheck.valid) return void res.status(400).json({ error: passwordCheck.message });

  const email = body.email!.trim().toLowerCase();
  const normalizedId = normalizeId(body.idNumber!);
  const idHash = idLookupHash(normalizedId);

  const database = db();
  const existingEmail = await database.select({ id: students.id }).from(students).where(eq(students.email, email)).limit(1);
  if (existingEmail.length > 0) return void res.status(409).json({ error: "an account with this email already exists" });
  const existingId = await database.select({ id: students.id }).from(students).where(eq(students.idNumberHash, idHash)).limit(1);
  if (existingId.length > 0) return void res.status(409).json({ error: "an account with this identification number already exists" });

  const passwordHash = await hashPassword(body.password!);

  const [created] = await database
    .insert(students)
    .values({
      fullName: body.fullName!.trim(),
      guardianName: body.guardianName!.trim(),
      countryResidence: body.countryResidence!.trim(),
      idType,
      idNumberEncrypted: encryptId(normalizedId),
      idNumberHash: idHash,
      email,
      mobile: body.mobile?.trim() || "",
      institution: body.institution!.trim(),
      passwordHash,
    })
    .returning({ id: students.id });

  setStudentSession(res, created.id);
  res.status(201).json({ id: created.id });
}

async function handleLogin(req: VercelRequest, res: VercelResponse) {
  const { email, password, remember } = (req.body ?? {}) as { email?: string; password?: string; remember?: boolean };
  if (!email || !password) return void res.status(400).json({ error: "email and password are required" });

  const database = db();
  const [student] = await database
    .select({ id: students.id, passwordHash: students.passwordHash })
    .from(students)
    .where(eq(students.email, email.trim().toLowerCase()))
    .limit(1);

  if (!student || !(await verifyPassword(password, student.passwordHash))) {
    res.status(401).json({ error: "incorrect email or password" });
    return;
  }
  setStudentSession(res, student.id, remember !== false);
  res.status(200).json({ id: student.id });
}

async function handleLogout(_req: VercelRequest, res: VercelResponse) {
  clearStudentSession(res);
  res.status(204).end();
}

async function handleMe(req: VercelRequest, res: VercelResponse) {
  const studentId = requireStudent(req);
  if (!studentId) return void res.status(401).json({ error: "not signed in" });

  const [student] = await db().select().from(students).where(eq(students.id, studentId)).limit(1);
  if (!student) return void res.status(401).json({ error: "not signed in" });

  const { passwordHash: _passwordHash, idNumberEncrypted, idNumberHash: _idNumberHash, ...rest } = student;
  res.status(200).json({ ...rest, idNumber: decryptId(idNumberEncrypted) });
}

async function handleWalletSession(req: VercelRequest, res: VercelResponse) {
  const { pubkey, timestamp, signature } = (req.body ?? {}) as { pubkey?: string; timestamp?: number; signature?: string };
  if (!pubkey || !timestamp || !signature) {
    res.status(400).json({ error: "pubkey, timestamp, and signature are required" });
    return;
  }
  if (!verifyWalletSignature(pubkey, timestamp, signature)) {
    res.status(401).json({ error: "signature verification failed" });
    return;
  }
  setTeacherSession(res, pubkey);
  res.status(200).json({ wallet: pubkey });
}

/*
 * ------------------------------------------------------------------------
 * Account-role management (Admin dashboard) -- folded into this same
 * function rather than a new file, for the identical Hobby-plan
 * function-count reason as the doc comment above. This file already owns
 * "who is this student account", and role is now a column on that same
 * account, so `users`/`promote`/`demote` are a natural extension of it
 * rather than a separate concern.
 */

async function handleListUsers(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { q, role } = req.query as { q?: string; role?: string };
  const roleParam = Array.isArray(role) ? role[0] : role;
  const qParam = Array.isArray(q) ? q[0] : q;

  const database = db();
  const conditions = [];
  if (roleParam && (ACCOUNT_ROLES as readonly string[]).includes(roleParam)) {
    conditions.push(eq(students.role, roleParam as AccountRole));
  }
  if (qParam && qParam.trim()) {
    const needle = `%${qParam.trim()}%`;
    conditions.push(or(ilike(students.fullName, needle), ilike(students.email, needle)));
  }

  let query = database
    .select({
      id: students.id,
      fullName: students.fullName,
      email: students.email,
      institution: students.institution,
      role: students.role,
      createdAt: students.createdAt,
    })
    .from(students)
    .$dynamic();
  // A second `.where()` call REPLACES the first rather than ANDing with
  // it (Drizzle's dynamic query builder just assigns `this.config.where`
  // each time) -- so both filters have to be combined into one `and(...)`
  // and applied in a single call, or searching by role AND text together
  // would silently drop whichever condition was applied first.
  if (conditions.length > 0) query = query.where(and(...conditions));

  const rows = await query.orderBy(students.createdAt);
  res.status(200).json(rows);
}

/**
 * Shared by `promote`/`demote`: the target's new role is always fixed by
 * which action was called (`editor` or `candidate`), never read from the
 * request body -- there is no request shape that can ask for "admin", and
 * no field a caller controls that changes what role they end up with.
 * Self-targeting and touching another admin are both refused outright.
 */
async function handleSetRole(req: VercelRequest, res: VercelResponse, targetRole: "editor" | "candidate") {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { studentId } = (req.body ?? {}) as { studentId?: string };
  if (!studentId) return void res.status(400).json({ error: "studentId is required" });
  if (studentId === caller.studentId) return void res.status(403).json({ error: "you cannot change your own role" });

  const database = db();
  const [target] = await database.select({ role: students.role }).from(students).where(eq(students.id, studentId)).limit(1);
  if (!target) return void res.status(404).json({ error: "no such account" });
  if (target.role === "admin") return void res.status(409).json({ error: "admin roles cannot be changed here" });
  if (target.role === targetRole) return void res.status(200).json({ id: studentId, role: targetRole });

  await database.update(students).set({ role: targetRole }).where(eq(students.id, studentId));
  res.status(200).json({ id: studentId, role: targetRole });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const raw = req.query.action;
  const action = Array.isArray(raw) ? raw[0] : raw;

  if (action === "register" && req.method === "POST") return handleRegister(req, res);
  if (action === "login" && req.method === "POST") return handleLogin(req, res);
  if (action === "logout" && req.method === "POST") return handleLogout(req, res);
  if (action === "me" && req.method === "GET") return handleMe(req, res);
  if (action === "wallet-session" && req.method === "POST") return handleWalletSession(req, res);
  if (action === "users" && req.method === "GET") return handleListUsers(req, res);
  if (action === "promote" && req.method === "POST") return handleSetRole(req, res, "editor");
  if (action === "demote" && req.method === "POST") return handleSetRole(req, res, "candidate");

  res.status(404).json({ error: "not found" });
}
