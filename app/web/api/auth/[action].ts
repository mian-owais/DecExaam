import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, eq, inArray, or, ilike, lt, sql } from "drizzle-orm";
import { db } from "../_db.js";
import { students, creators, testUsage, testListings, ACCOUNT_ROLES, CREATOR_STATUSES, type AccountRole, type CreatorStatus } from "../../src/db/schema.js";
import { encryptId, idLookupHash, decryptId } from "../_crypto.js";
import { fetchCreatorTestStats, fetchTestSessionAuthority, findMissingSessions } from "../_evm.js";
import { firstParam, parseSessionId, parseWallet, sameWallet } from "../_ids.js";
import { FREE_MAX_TESTS, FREE_MAX_STUDENTS, mcqCountFitsTier, type Tier } from "../../src/pricingRules.js";
import {
  clearStudentSession,
  hashPassword,
  requireAccountRole,
  requireStudent,
  requireTeacherWallet,
  setStudentSession,
  setTeacherSession,
  verifyPassword,
} from "../_auth.js";
import { consumeWalletChallenge, pruneExpiredWalletChallenges } from "../_walletAuth.js";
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
  // `pubkey` is the wallet's `0x` address -- the field kept its name from
  // the Solana client -- `timestamp` is milliseconds, and `signature` is
  // the 65-byte `personal_sign` output as `0x` hex.
  const { pubkey, timestamp, signature } = (req.body ?? {}) as { pubkey?: unknown; timestamp?: unknown; signature?: unknown };
  if (!pubkey || !timestamp || !signature) {
    res.status(400).json({ error: "pubkey, timestamp, and signature are required" });
    return;
  }
  // Shape only. Whether the signature is *valid* is answered below with a
  // 401; this just keeps a non-string out of code written for strings.
  const wallet = parseWallet(pubkey);
  if (typeof pubkey !== "string" || !wallet || typeof timestamp !== "number" || typeof signature !== "string") {
    res.status(400).json({ error: "pubkey must be a 0x wallet address, timestamp a number, and signature a 0x hex string" });
    return;
  }
  // Verifies the signature AND burns the challenge, so a captured payload
  // cannot be replayed for the rest of its five-minute window. A teacher
  // session authorises the endpoint that decrypts student national ID
  // numbers, so "short-lived" was not a strong enough guarantee on its own.
  //
  // `pubkey` goes in exactly as received, not lowercased: the address is
  // part of the text the wallet signed, so the message has to be rebuilt
  // from the same spelling.
  const outcome = await consumeWalletChallenge(pubkey, timestamp, signature);
  if (outcome !== "ok") {
    // One message for both cases on purpose: telling a caller that their
    // signature was valid but already spent confirms they hold a real
    // captured payload, which is information worth withholding. The
    // distinction is kept server-side for diagnosis.
    if (outcome === "replayed") {
      console.warn(`Rejected a replayed wallet challenge for ${wallet} at ${timestamp}`);
    }
    res.status(401).json({ error: "signature verification failed" });
    return;
  }

  // From here on the wallet is its lowercase form -- in the session, in
  // every row it goes on to write, and in this response.
  setTeacherSession(res, wallet);
  res.status(200).json({ wallet });

  // After the response: housekeeping must not add latency to a sign-in.
  void pruneExpiredWalletChallenges();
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

/**
 * Permanent, irreversible account deletion -- not a status flip like
 * promote/demote above. `db/schema.ts`'s three foreign keys into
 * `students` are what actually define "relevant memory" here, not this
 * function's own logic: `join_requests`/`notifications` are declared
 * ON DELETE CASCADE (personal data, no other reader, gone with the
 * account), `creators.decided_by_student_id` is ON DELETE SET NULL
 * (losing which admin decided a creator request is fine; losing the
 * creator's own approval history is not), and `blog_posts.author_id`
 * deliberately has NO cascade -- a published post is public content, not
 * personal data, so deleting an Editor/Admin who still has posts fails
 * with a clean 409 (caught below via Postgres's 23503 foreign_key_
 * violation) instead of silently destroying or orphaning their work.
 *
 * Nothing in Vercel Blob needs cleaning up for this: storage.ts's blobs
 * are content-addressed (keyed by a SHA-256 of the bytes, never by
 * student id), so there is no "this student's file" to find and delete.
 */
async function handleDeleteUser(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { studentId } = (req.body ?? {}) as { studentId?: string };
  if (!studentId) return void res.status(400).json({ error: "studentId is required" });
  if (studentId === caller.studentId) return void res.status(403).json({ error: "you cannot delete your own account" });

  const database = db();
  const [target] = await database.select({ role: students.role }).from(students).where(eq(students.id, studentId)).limit(1);
  if (!target) return void res.status(404).json({ error: "no such account" });
  // Mirrors handleSetRole's own admin protection above -- an admin
  // account is never touchable through this endpoint, deletion included.
  if (target.role === "admin") return void res.status(409).json({ error: "admin accounts cannot be deleted here" });

  try {
    await database.delete(students).where(eq(students.id, studentId));
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "23503") {
      res.status(409).json({ error: "this account has authored blog posts and cannot be deleted -- delete or reassign their posts first" });
      return;
    }
    throw err;
  }
  res.status(204).end();
}

/*
 * ------------------------------------------------------------------------
 * Test-creator registration & admin approval -- same Hobby-plan reason as
 * above for folding this in rather than a new file. A test creator has no
 * email/password account at all (see the `creators` table's own doc
 * comment in db/schema.ts) -- its identity IS a wallet, proven here via
 * requireTeacherWallet (the same signed-wallet-challenge session every other
 * teacher-only endpoint already requires), never a client-supplied address.
 */

type CreatorRegisterBody = {
  fullName?: string; guardianName?: string; countryResidence?: string;
  idType?: IdType; idNumber?: string; email?: string; mobile?: string; institution?: string;
  brandName?: string; brandLogoUri?: string;
};

// "store://<sha256hex>" -- the exact shape src/brandLogo.ts's
// uploadBrandLogo produces, and the only shape ever allowed into
// creators.brandLogoUri. This IS the security boundary: brandLogoUri is
// rendered as an <img src> on two fully public pages (ClassResultSheet,
// CertificatePage) and is `fetch`ed by the certificate canvas
// (certificateImage.ts), so accepting an arbitrary caller-supplied URL
// here would let a "creator" point every viewer of a public certificate
// or result sheet at a host of their choosing -- an off-site beacon that
// fires on every view, or a logo that can be swapped out from under an
// already-approved profile. Pinning it to the content-addressed store
// makes the bytes immutable (the key IS their sha256) and same-origin
// fronted, matching src/brandLogo.ts's own client-side `isBrandLogoUri`.
const BRAND_LOGO_URI_RE = /^store:\/\/[a-f0-9]{64}$/;
const MAX_BRAND_NAME_LENGTH = 64;

/**
 * Shared by handleCreatorRegister and handleCreatorUpdateBrand so the two
 * write paths can't drift into accepting different values. Returns
 * `undefined` on success ({brandName, brandLogoUri}, either possibly
 * null) or a user-facing error string.
 */
function parseBrandFields(body: { brandName?: string; brandLogoUri?: string }):
  | { brandName: string | null; brandLogoUri: string | null }
  | { error: string } {
  const rawName = body.brandName?.trim() || "";
  if (rawName.length > MAX_BRAND_NAME_LENGTH) {
    return { error: `brand name must be ${MAX_BRAND_NAME_LENGTH} characters or fewer` };
  }
  const rawUri = body.brandLogoUri?.trim() || "";
  if (rawUri && !BRAND_LOGO_URI_RE.test(rawUri)) {
    return { error: "invalid brand logo" };
  }
  return { brandName: rawName || null, brandLogoUri: rawUri || null };
}

async function handleCreatorRegister(req: VercelRequest, res: VercelResponse) {
  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const body = (req.body ?? {}) as CreatorRegisterBody;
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

  const email = body.email!.trim().toLowerCase();
  const normalizedId = normalizeId(body.idNumber!);
  const idHash = idLookupHash(normalizedId);

  const database = db();
  // Cross-wallet ID-number collision: a friendly pre-check rather than
  // relying on the unique index alone, same non-atomic-but-accepted
  // tradeoff handleRegister already makes for students -- the actually
  // reachable race here (one wallet double-submitting) is made airtight
  // below via the wallet-conflict insert; two different institutions
  // submitting the identical ID number in the same instant is not.
  const existingId = await database.select({ id: creators.id }).from(creators).where(eq(creators.idNumberHash, idHash)).limit(1);
  if (existingId.length > 0) return void res.status(409).json({ error: "a creator profile with this identification number already exists" });

  const brandFields = parseBrandFields(body);
  if ("error" in brandFields) return void res.status(400).json({ error: brandFields.error });

  const profile = {
    fullName: body.fullName!.trim(),
    guardianName: body.guardianName!.trim(),
    countryResidence: body.countryResidence!.trim(),
    idType,
    idNumberEncrypted: encryptId(normalizedId),
    idNumberHash: idHash,
    email,
    mobile: body.mobile?.trim() || "",
    institution: body.institution!.trim(),
    ...brandFields,
  };

  // Atomic try-insert first: two rapid submits from the same wallet (a
  // double-click, or a resubmit fired before the first response lands)
  // must not throw a raw 23505 -- `ON CONFLICT (wallet) DO NOTHING` makes
  // "first request wins the insert" a single statement instead of a
  // read-then-write race.
  const [inserted] = await database
    .insert(creators)
    .values({ wallet, ...profile })
    .onConflictDoNothing({ target: creators.wallet })
    .returning();

  if (inserted) {
    res.status(201).json({ id: inserted.id, status: inserted.status });
    return;
  }

  const [existing] = await database.select().from(creators).where(eq(creators.wallet, wallet)).limit(1);
  if (existing && (existing.status === "pending" || existing.status === "approved")) {
    res.status(409).json({ error: "a creator profile already exists for this wallet" });
    return;
  }

  // Resubmitting after rejection/removal: an atomic conditional update,
  // not a blind write -- the `status IN (...)` in the WHERE clause means
  // an admin decision landing between our SELECT above and this UPDATE
  // simply matches zero rows instead of being silently overwritten.
  // Explicitly clearing decidedAt/decidedByStudentId/rejectionReason so a
  // freshly-resubmitted, still-pending row doesn't keep showing a stale
  // rejection reason in the admin UI.
  const [updated] = await database
    .update(creators)
    .set({ ...profile, status: "pending", decidedAt: null, decidedByStudentId: null, rejectionReason: null })
    .where(and(eq(creators.wallet, wallet), or(eq(creators.status, "rejected"), eq(creators.status, "removed"))))
    .returning();

  if (!updated) {
    res.status(409).json({ error: "a creator profile already exists for this wallet" });
    return;
  }
  res.status(200).json({ id: updated.id, status: updated.status });
}

async function handleCreatorStatus(req: VercelRequest, res: VercelResponse) {
  const wallet = requireTeacherWallet(req);
  // Distinct from "none" (signed in, never registered) -- lets the
  // frontend tell "hasn't proven wallet ownership yet" apart from
  // "proven, but no profile on file", which call for different UI.
  if (!wallet) return void res.status(200).json({ status: "unauthenticated" });

  const [row] = await db().select({ status: creators.status, rejectionReason: creators.rejectionReason, freeTestsUsed: creators.freeTestsUsed, tier: creators.tier }).from(creators).where(eq(creators.wallet, wallet)).limit(1);
  if (!row) return void res.status(200).json({ status: "none", freeTestsUsed: 0, tier: "free" });
  res.status(200).json({ status: row.status, rejectionReason: row.rejectionReason, freeTestsUsed: row.freeTestsUsed, tier: row.tier });
}

/**
 * Public and unauthenticated on purpose: this is what puts a creator's
 * brand name/logo on ResultsPage's class result sheet and
 * CertificatePage's certificate download, both of which are fully public,
 * wallet-less pages with no session of their own -- see those pages' own
 * doc comments. Always 200, never 404, even for a wallet with no
 * `creators` row at all, so every caller needs exactly one branch instead
 * of a null-vs-missing distinction nobody acts on differently.
 *
 * Deliberately NOT gated on `creators.status`: branding is cosmetic, and
 * admin approval already gates the thing that matters (creating tests at
 * all). Gating this too would make a *removed* creator's already-issued,
 * still-verifiable certificates silently revert to DecExam branding,
 * which is a worse outcome than leaving a removed creator's name on
 * documents that already exist.
 *
 * Cacheable at the edge: the response reads no cookie and carries no
 * per-caller variation, and a brand is near-immutable once set -- a
 * change simply takes up to the max-age below to reach every viewer,
 * which is an acceptable tradeoff for cutting DB load on a page that
 * polls (ResultsPage.tsx's useAutoRefresh).
 */
async function handleCreatorBrand(req: VercelRequest, res: VercelResponse) {
  // Lowercased before the lookup: this is usually called with a session's
  // on-chain authority, which arrives in its mixed-case checksummed form,
  // while `creators.wallet` is stored lowercase.
  const wallet = parseWallet(firstParam(req.query.wallet));
  if (!wallet) {
    res.status(400).json({ error: "a valid wallet address is required" });
    return;
  }

  const [row] = await db().select({ brandName: creators.brandName, brandLogoUri: creators.brandLogoUri }).from(creators).where(eq(creators.wallet, wallet)).limit(1);
  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=600, stale-while-revalidate=86400");
  res.status(200).json({ brandName: row?.brandName ?? null, brandLogoUri: row?.brandLogoUri ?? null });
}

/**
 * Lets an ALREADY-registered creator set or change their brand after the
 * fact -- handleCreatorRegister's own write path only ever accepts a
 * profile while status is pending/rejected/removed (see its
 * onConflictDoNothing/conditional-UPDATE pair above), so an approved
 * creator -- and every grandfathered wallet approved with a fully null
 * profile in the first place -- would otherwise have no way to ever set a
 * brand at all. No status check here: unlike the rest of a creator's KYC
 * profile, branding is cosmetic and independent of approval, so this
 * stays open regardless of status (including to a `removed` creator --
 * they can't create new tests either way, and letting them fix a brand
 * typo on already-issued certificates is strictly better than not).
 */
async function handleCreatorUpdateBrand(req: VercelRequest, res: VercelResponse) {
  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const body = (req.body ?? {}) as { brandName?: string; brandLogoUri?: string };
  const brandFields = parseBrandFields(body);
  if ("error" in brandFields) return void res.status(400).json({ error: brandFields.error });

  const [updated] = await db().update(creators).set(brandFields).where(eq(creators.wallet, wallet)).returning({ id: creators.id });
  if (!updated) return void res.status(404).json({ error: "no creator profile exists for this wallet" });
  res.status(200).json(brandFields);
}

async function handleListCreators(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { q, status } = req.query as { q?: string; status?: string };
  const statusParam = Array.isArray(status) ? status[0] : status;
  const qParam = Array.isArray(q) ? q[0] : q;

  const database = db();
  const conditions = [];
  if (statusParam && (CREATOR_STATUSES as readonly string[]).includes(statusParam)) {
    conditions.push(eq(creators.status, statusParam as CreatorStatus));
  }
  if (qParam && qParam.trim()) {
    const needle = `%${qParam.trim()}%`;
    conditions.push(or(ilike(creators.fullName, needle), ilike(creators.email, needle), ilike(creators.institution, needle), ilike(creators.wallet, needle)));
  }

  // Never idNumberEncrypted/idNumberHash -- same non-sensitive-columns-only
  // shape handleListUsers already returns for students.
  let query = database
    .select({
      id: creators.id,
      wallet: creators.wallet,
      fullName: creators.fullName,
      email: creators.email,
      institution: creators.institution,
      status: creators.status,
      requestedAt: creators.requestedAt,
      decidedAt: creators.decidedAt,
      rejectionReason: creators.rejectionReason,
      tier: creators.tier,
    })
    .from(creators)
    .$dynamic();
  if (conditions.length > 0) query = query.where(and(...conditions));

  const rows = await query.orderBy(creators.requestedAt);
  res.status(200).json(rows);
}

/**
 * Shared by approve/reject/remove: `approve` is allowed from any
 * non-approved state (pending, rejected, OR removed -- an admin can
 * directly reinstate a removed creator, not just wait for them to
 * resubmit). `reject` only makes sense against a fresh `pending` request;
 * `remove` only against a currently `approved` creator -- each of those
 * two is refused with 409 outside its one valid starting state.
 */
async function handleCreatorDecision(req: VercelRequest, res: VercelResponse, targetStatus: CreatorStatus) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { creatorId, reason } = (req.body ?? {}) as { creatorId?: string; reason?: string };
  if (!creatorId) return void res.status(400).json({ error: "creatorId is required" });

  const database = db();
  const [target] = await database.select({ status: creators.status }).from(creators).where(eq(creators.id, creatorId)).limit(1);
  if (!target) return void res.status(404).json({ error: "no such creator request" });

  if (targetStatus === "approved" && target.status === "approved") {
    return void res.status(200).json({ id: creatorId, status: "approved" });
  }
  if (targetStatus === "rejected" && target.status !== "pending") {
    return void res.status(409).json({ error: "only a pending request can be rejected" });
  }
  if (targetStatus === "removed" && target.status !== "approved") {
    return void res.status(409).json({ error: "only an approved creator can be removed" });
  }

  await database
    .update(creators)
    .set({
      status: targetStatus,
      decidedAt: new Date(),
      decidedByStudentId: caller.studentId,
      rejectionReason: targetStatus === "approved" ? null : reason?.trim() || null,
    })
    .where(eq(creators.id, creatorId));
  res.status(200).json({ id: creatorId, status: targetStatus });
}

const TIERS: Tier[] = ["free", "extended"];

/**
 * Admin-only: moves a creator's account between Free and Extended. This
 * is the only way a creator's tier ever changes -- there is no self-serve
 * upgrade path, and CreateSession.tsx has no picker of its own anymore.
 * Doesn't touch already-recorded testUsage rows -- those are a snapshot
 * of the tier a given test was created under, not a live pointer back
 * here, so changing a creator's tier only affects tests they create from
 * now on.
 */
async function handleSetCreatorTier(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { creatorId, tier } = (req.body ?? {}) as { creatorId?: string; tier?: Tier };
  if (!creatorId) return void res.status(400).json({ error: "creatorId is required" });
  if (!tier || !TIERS.includes(tier)) return void res.status(400).json({ error: "invalid tier" });

  const database = db();
  const [target] = await database.select({ id: creators.id }).from(creators).where(eq(creators.id, creatorId)).limit(1);
  if (!target) return void res.status(404).json({ error: "no such creator" });

  await database.update(creators).set({ tier }).where(eq(creators.id, creatorId));
  res.status(200).json({ id: creatorId, tier });
}

/** Resolves a creatorId to its wallet, or writes the error response. Shared by the three handlers below. */
async function creatorWalletOr404(res: VercelResponse, creatorId: string | undefined): Promise<string | null> {
  if (!creatorId) {
    res.status(400).json({ error: "creatorId is required" });
    return null;
  }
  const [target] = await db().select({ wallet: creators.wallet }).from(creators).where(eq(creators.id, creatorId)).limit(1);
  if (!target) {
    res.status(404).json({ error: "no such creator" });
    return null;
  }
  return target.wallet;
}

/**
 * Everything a creator has actually done: their tests, and per test how
 * many students are registered and certified.
 *
 * The test list is a DB read, not a chain read -- testUsage has one
 * mandatory row per on-chain test whether or not the creator chose to list
 * it publicly, so it is the complete list. testListings is opt-in and is
 * only joined for the human-readable title.
 *
 * The counts are the opposite: they can only come from chain. joinRequests
 * has no row for a student registered directly through RegisterStudents.tsx
 * (see the note in api/tests/[pda]/requests.ts), rollLabels has none for a
 * self-service registration, and certificates have no database
 * representation at all. fetchCreatorTestStats reads them from the
 * creator's own sessions (one batched `getSession` per test), cached per
 * instance.
 *
 * A test can appear on chain but not in testUsage if recordTest failed
 * after initializeTestSession succeeded, so the two sources are merged
 * rather than one being trusted to cover the other.
 */
async function handleCreatorDetail(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const raw = req.query.creatorId;
  const wallet = await creatorWalletOr404(res, Array.isArray(raw) ? raw[0] : raw);
  if (!wallet) return;

  const rows = await db()
    .select({
      testPda: testUsage.testPda,
      tier: testUsage.tier,
      mcqCount: testUsage.mcqCount,
      maxStudents: testUsage.maxStudents,
      createdAt: testUsage.createdAt,
      title: testListings.title,
      listed: testListings.testPda,
    })
    .from(testUsage)
    .leftJoin(testListings, eq(testListings.testPda, testUsage.testPda))
    .where(eq(testUsage.createdByWallet, wallet))
    .orderBy(testUsage.createdAt);

  // A chain read that fails must not take the page down with it -- the test
  // list is still worth showing, with the counts marked unavailable rather
  // than silently rendered as zero.
  let stats: Map<string, { registered: number; certified: number }> | null = null;
  try {
    stats = await fetchCreatorTestStats(wallet);
  } catch {
    stats = null;
  }

  const known = new Set(rows.map((r) => r.testPda));
  const tests = rows.map((r) => ({
    testPda: r.testPda,
    title: r.title,
    listed: r.listed !== null,
    tier: r.tier,
    mcqCount: r.mcqCount,
    maxStudents: r.maxStudents,
    createdAt: r.createdAt,
    registered: stats?.get(r.testPda)?.registered ?? null,
    certified: stats?.get(r.testPda)?.certified ?? null,
  }));

  // On chain but with no testUsage row. Rare, and worth surfacing rather
  // than hiding: it means bookkeeping is out of step with reality, and it
  // is exactly the case a quota check would miss.
  const orphans = [...(stats?.keys() ?? [])]
    .filter((pda) => !known.has(pda))
    .map((pda) => ({
      testPda: pda,
      title: null,
      listed: false,
      tier: null,
      mcqCount: null,
      maxStudents: null,
      createdAt: null,
      registered: stats?.get(pda)?.registered ?? null,
      certified: stats?.get(pda)?.certified ?? null,
    }));

  res.status(200).json({ wallet, statsAvailable: stats !== null, tests: [...tests, ...orphans] });
}

/**
 * Pulls every listing this creator published, so their tests stop being
 * publicly discoverable.
 *
 * Only testListings is touched. testUsage stays, because it is what quota
 * enforcement and the free-tier student cap read; deleting it would hand
 * the creator their free tests back. The on-chain test is untouched and
 * anyone holding a direct link can still sit it -- unlisting is removal
 * from discovery, not revocation, and the UI says so.
 */
async function handleUnlistCreatorTests(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { creatorId } = (req.body ?? {}) as { creatorId?: string };
  const wallet = await creatorWalletOr404(res, creatorId);
  if (!wallet) return;

  const removed = await db().delete(testListings).where(eq(testListings.createdByWallet, wallet)).returning({ testPda: testListings.testPda });
  res.status(200).json({ unlisted: removed.length });
}

/**
 * Deletes the creator row and nothing else.
 *
 * Everything they made survives: their on-chain tests, registrations and
 * certificates are on a ledger this program has no authority to rewrite,
 * and testUsage/joinRequests/rollLabels are deliberately left so a student
 * mid-exam can still log in with their roll number and verify their result
 * afterwards. What this removes is the account -- the wallet can no longer
 * sign in as a creator or create anything new.
 *
 * Their listings stay public, so the app keeps advertising the tests of an
 * account that no longer exists. That is the chosen behaviour, not an
 * oversight; creator-unlist-tests is the separate action for it and the UI
 * offers both in the same dialog.
 */
async function handleDeleteCreator(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { creatorId } = (req.body ?? {}) as { creatorId?: string };
  const wallet = await creatorWalletOr404(res, creatorId);
  if (!wallet) return;

  await db().delete(creators).where(eq(creators.id, creatorId as string));
  res.status(204).end();
}

/**
 * Removes bookkeeping rows for this creator's tests that no longer exist on
 * chain -- a test the creator closed via closeSession, whose testUsage row
 * is written once and never edited, so it outlives the thing it describes.
 *
 * Only rows whose session the contract positively reports as closed are
 * touched (see findMissingSessions). "Does not exist" is not good enough
 * when the answer is used to delete: a backend pointed at the wrong chain,
 * or at a redeployed contract, would otherwise quietly prune live tests.
 *
 * This does NOT give a free-tier creator their quota back. That is
 * creators.freeTestsUsed, a lifetime counter incremented at record-test and
 * never derived from these rows -- closing a test has never refunded it and
 * this does not change that. What the rows still do is answer
 * `maxStudents` for the free-tier student cap, which is meaningless for a
 * test nobody can join because it does not exist.
 *
 * testListings goes with it for the same session ids. A listing pointing at a
 * closed test is worse than a stale usage row: it is publicly discoverable
 * and leads students to request a place on something that is not there.
 */
async function handlePruneCreatorTests(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const { creatorId } = (req.body ?? {}) as { creatorId?: string };
  const wallet = await creatorWalletOr404(res, creatorId);
  if (!wallet) return;

  const database = db();
  const rows = await database.select({ testPda: testUsage.testPda }).from(testUsage).where(eq(testUsage.createdByWallet, wallet));
  if (rows.length === 0) return void res.status(200).json({ pruned: 0, testPdas: [] });

  // A chain read that fails must delete nothing. Without this, an RPC
  // outage would look identical to "every test was closed".
  let missing: string[];
  try {
    missing = await findMissingSessions(rows.map((r) => r.testPda));
  } catch {
    return void res.status(503).json({ error: "could not reach the chain -- nothing was removed" });
  }
  if (missing.length === 0) return void res.status(200).json({ pruned: 0, testPdas: [] });

  await database.delete(testListings).where(inArray(testListings.testPda, missing));
  await database.delete(testUsage).where(inArray(testUsage.testPda, missing));
  res.status(200).json({ pruned: missing.length, testPdas: missing });
}

/**
 * Mandatory bookkeeping for every test, paid or free -- called once from
 * CreateSession.tsx right after its on-chain initializeTestSession call
 * succeeds. testListings (the public-listing table) is NOT this record: a
 * creator can skip listing their test entirely and it still works via
 * direct on-chain registration, so it can't be what quota tracking or the
 * free-tier student cap hang off. This can.
 *
 * The tier is looked up here from the caller's own `creators.tier` --
 * never accepted from the client. There is no picker in CreateSession.tsx
 * anymore for a manipulated frontend to lie about in the first place, but
 * this would still be the wrong place to trust a client-supplied label
 * even if there were: tier is an account-level fact an admin sets
 * (AdminCreators.tsx), not something a request body gets to assert.
 *
 * Ordering matters here more than it looks: the testUsage row is
 * inserted FIRST, and the free-tier credit is only consumed AFTER that
 * insert is confirmed to have created a genuinely new row. This driver
 * has no transactions (drizzle-orm/neon-http's session throws "No
 * transactions support" if you try `db().transaction(...)`), so the two
 * writes below are unavoidably two separate statements -- if a credit
 * were consumed first and the process died (or threw) before the insert
 * landed, that credit would be gone with no test to show for it, and a
 * client retry would burn a second one on top (the idempotency check
 * below would find nothing yet, since the first insert never happened).
 * Insert-first means the worst case is the opposite and far cheaper: an
 * occasional free test that isn't decremented. The counter's only job is
 * an accurate remaining-count display -- see this function's own 409
 * path below, and RegisterStudents.tsx's client-side-only cap check --
 * nothing downstream actually gates on it being exact.
 */
async function handleRecordTest(req: VercelRequest, res: VercelResponse) {
  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const { testPda: rawTestPda, mcqCount } = (req.body ?? {}) as { testPda?: unknown; mcqCount?: number };
  if (!rawTestPda) return void res.status(400).json({ error: "testPda is required" });
  // `testPda` is the session id (the contract's bytes32) -- the name is a
  // holdover. Lowercased here so the row this writes is found again by
  // every other endpoint, whatever case their caller used.
  const testPda = parseSessionId(rawTestPda);
  if (!testPda) return void res.status(400).json({ error: "testPda must be a session id (0x + 64 hex characters)" });
  if (typeof mcqCount !== "number" || !Number.isInteger(mcqCount) || mcqCount < 1) {
    return void res.status(400).json({ error: "mcqCount must be a positive integer" });
  }

  const [creatorRow] = await db().select({ tier: creators.tier }).from(creators).where(eq(creators.wallet, wallet)).limit(1);
  const tier: Tier = creatorRow?.tier ?? "free";
  if (!mcqCountFitsTier(tier, mcqCount)) {
    return void res.status(400).json({ error: `${mcqCount} questions doesn't fit your account's ${tier} plan` });
  }

  const onChainAuthority = await fetchTestSessionAuthority(testPda);
  if (!sameWallet(onChainAuthority, wallet)) {
    return void res.status(403).json({ error: "this wallet is not the on-chain authority for that test" });
  }

  const database = db();

  // Idempotent replay -- a retried request (network blip, double-invoke)
  // for a test already recorded returns the existing row unchanged,
  // rather than re-processing (and, for a free test, re-consuming a
  // credit it already consumed the first time).
  const [existing] = await database.select().from(testUsage).where(eq(testUsage.testPda, testPda)).limit(1);
  if (existing) return void res.status(200).json(existing);

  const [inserted] = await database
    .insert(testUsage)
    .values({
      testPda,
      createdByWallet: wallet,
      tier,
      mcqCount,
      maxStudents: tier === "free" ? FREE_MAX_STUDENTS : null,
    })
    .onConflictDoNothing({ target: testUsage.testPda })
    .returning();

  if (!inserted) {
    // Lost a race against a concurrent identical call -- whoever won
    // already recorded it; return that row rather than erroring.
    const [raced] = await database.select().from(testUsage).where(eq(testUsage.testPda, testPda)).limit(1);
    return void res.status(200).json(raced);
  }

  if (tier === "free") {
    const [credited] = await database
      .update(creators)
      .set({ freeTestsUsed: sql`${creators.freeTestsUsed} + 1` })
      .where(and(eq(creators.wallet, wallet), eq(creators.status, "approved"), lt(creators.freeTestsUsed, FREE_MAX_TESTS)))
      .returning({ freeTestsUsed: creators.freeTestsUsed });
    if (!credited) {
      // The on-chain test already exists and is now recorded either way --
      // refusing to acknowledge that here would fix nothing. This just
      // means the remaining-count display undercounts by one until an
      // admin/operator notices, which is the safe direction to be wrong in.
      console.error(`record-test: quota exhausted or wallet not approved after testUsage insert -- wallet=${wallet} testPda=${testPda}`);
    }
  }

  res.status(201).json(inserted);
}

/**
 * Deliberately unauthenticated -- testUsage carries no PII (just tier/
 * mcqCount/maxStudents), and this is what RegisterStudents.tsx's
 * client-side cap guard fetches. Requiring requireTeacherWallet here
 * would make it the first-ever backend call (and first-ever wallet
 * sign-in prompt) on that page's direct-registration flow, which
 * today makes zero /api/* calls at all -- a real regression for the
 * common case of a test that was never publicly listed.
 */
async function handleTestUsage(req: VercelRequest, res: VercelResponse) {
  const testPda = parseSessionId(firstParam(req.query.testPda));
  if (!testPda) return void res.status(400).json({ error: "testPda is required" });

  const [row] = await db().select().from(testUsage).where(eq(testUsage.testPda, testPda)).limit(1);
  if (!row) return void res.status(404).json({ error: "no usage record for this test" });
  res.status(200).json(row);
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
  if (action === "delete-user" && req.method === "POST") return handleDeleteUser(req, res);
  if (action === "creator-register" && req.method === "POST") return handleCreatorRegister(req, res);
  if (action === "creator-status" && req.method === "GET") return handleCreatorStatus(req, res);
  if (action === "creator-brand" && req.method === "GET") return handleCreatorBrand(req, res);
  if (action === "creator-update-brand" && req.method === "POST") return handleCreatorUpdateBrand(req, res);
  if (action === "creators" && req.method === "GET") return handleListCreators(req, res);
  if (action === "creator-approve" && req.method === "POST") return handleCreatorDecision(req, res, "approved");
  if (action === "creator-reject" && req.method === "POST") return handleCreatorDecision(req, res, "rejected");
  if (action === "creator-remove" && req.method === "POST") return handleCreatorDecision(req, res, "removed");
  if (action === "creator-set-tier" && req.method === "POST") return handleSetCreatorTier(req, res);
  if (action === "creator-detail" && req.method === "GET") return handleCreatorDetail(req, res);
  if (action === "creator-unlist-tests" && req.method === "POST") return handleUnlistCreatorTests(req, res);
  if (action === "creator-delete" && req.method === "POST") return handleDeleteCreator(req, res);
  if (action === "creator-prune-tests" && req.method === "POST") return handlePruneCreatorTests(req, res);
  if (action === "record-test" && req.method === "POST") return handleRecordTest(req, res);
  if (action === "test-usage" && req.method === "GET") return handleTestUsage(req, res);

  res.status(404).json({ error: "not found" });
}
