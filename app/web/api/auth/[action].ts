import type { VercelRequest, VercelResponse } from "@vercel/node";
import { eq } from "drizzle-orm";
import { db } from "../_db.js";
import { students } from "../../src/db/schema.js";
import { encryptId, idLookupHash, decryptId } from "../_crypto.js";
import { clearStudentSession, hashPassword, requireStudent, setStudentSession, setTeacherSession, verifyPassword } from "../_auth.js";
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
  fullName?: string; guardianName?: string; gender?: string; dob?: string; nationality?: string;
  countryResidence?: string; provinceState?: string; city?: string; address?: string;
  idType?: IdType; idNumber?: string; idExpiry?: string; email?: string; mobile?: string; altMobile?: string;
  institution?: string; educationLevel?: string; classGrade?: string; externalStudentId?: string; password?: string;
};

const REQUIRED_STRING_FIELDS: (keyof RegisterBody)[] = [
  "fullName", "guardianName", "gender", "dob", "nationality", "countryResidence",
  "provinceState", "city", "address", "institution", "educationLevel", "classGrade",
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
      gender: body.gender!.trim(),
      dob: body.dob!.trim(),
      nationality: body.nationality!.trim(),
      countryResidence: body.countryResidence!.trim(),
      provinceState: body.provinceState!.trim(),
      city: body.city!.trim(),
      address: body.address!.trim(),
      idType,
      idNumberEncrypted: encryptId(normalizedId),
      idNumberHash: idHash,
      idExpiry: body.idExpiry?.trim() || null,
      email,
      mobile: body.mobile!.trim(),
      altMobile: body.altMobile?.trim() || null,
      institution: body.institution!.trim(),
      educationLevel: body.educationLevel!.trim(),
      classGrade: body.classGrade!.trim(),
      externalStudentId: body.externalStudentId?.trim() || null,
      passwordHash,
    })
    .returning({ id: students.id });

  setStudentSession(res, created.id);
  res.status(201).json({ id: created.id });
}

async function handleLogin(req: VercelRequest, res: VercelResponse) {
  const { email, password } = (req.body ?? {}) as { email?: string; password?: string };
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
  setStudentSession(res, student.id);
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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const raw = req.query.action;
  const action = Array.isArray(raw) ? raw[0] : raw;

  if (action === "register" && req.method === "POST") return handleRegister(req, res);
  if (action === "login" && req.method === "POST") return handleLogin(req, res);
  if (action === "logout" && req.method === "POST") return handleLogout(req, res);
  if (action === "me" && req.method === "GET") return handleMe(req, res);
  if (action === "wallet-session" && req.method === "POST") return handleWalletSession(req, res);

  res.status(404).json({ error: "not found" });
}
