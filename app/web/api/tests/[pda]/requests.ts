import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "../../_db.js";
import { auditLog, joinRequests, studentExamKeys, students, testListings, testUsage, type RequestStatus } from "../../../src/db/schema.js";
import { requireStudent, requireTeacherWallet } from "../../_auth.js";
import { decryptId, idLookupHash } from "../../_crypto.js";
import { maskId } from "../../../src/idMask.js";
import { normalizeId, type IdType } from "../../../src/idFormat.js";
import { fetchTestSessionStartTime } from "../../_solana.js";

const PAGE_SIZE = 20;

function pdaFromReq(req: VercelRequest): string | null {
  const raw = req.query.pda;
  const pda = Array.isArray(raw) ? raw[0] : raw;
  return pda || null;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

async function handleGet(req: VercelRequest, res: VercelResponse, pda: string) {
  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const database = db();
  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, pda)).limit(1);
  if (!listing || listing.createdByWallet !== wallet) {
    res.status(403).json({ error: "you are not the creator of this test" });
    return;
  }

  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const status = typeof req.query.status === "string" ? req.query.status : "";
  const country = typeof req.query.country === "string" ? req.query.country : "";
  const sort = oneOf(req.query.sort, ["newest", "oldest", "name"] as const, "newest");
  const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);

  const conditions = [eq(joinRequests.testPda, pda)];
  if (status) conditions.push(eq(joinRequests.status, status as RequestStatus));
  if (country) conditions.push(eq(students.countryResidence, country));
  if (q) {
    conditions.push(or(ilike(students.fullName, `%${q}%`), eq(students.idNumberHash, idLookupHash(normalizeId(q))))!);
  }

  const order =
    sort === "oldest" ? asc(joinRequests.requestedAt) : sort === "name" ? asc(students.fullName) : desc(joinRequests.requestedAt);
  const whereClause = and(...conditions);

  const [{ count }] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(joinRequests)
    .innerJoin(students, eq(joinRequests.studentId, students.id))
    .where(whereClause);

  const rows = await database
    .select({
      id: joinRequests.id,
      status: joinRequests.status,
      requestedAt: joinRequests.requestedAt,
      rollNumber: joinRequests.rollNumber,
      studentId: students.id,
      fullName: students.fullName,
      guardianName: students.guardianName,
      idType: students.idType,
      idNumberEncrypted: students.idNumberEncrypted,
      countryResidence: students.countryResidence,
      email: students.email,
      mobile: students.mobile,
      institution: students.institution,
    })
    .from(joinRequests)
    .innerJoin(students, eq(joinRequests.studentId, students.id))
    .where(whereClause)
    .orderBy(order)
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);

  const items = rows.map((r) => ({
    id: r.id,
    status: r.status,
    requestedAt: r.requestedAt,
    rollNumber: r.rollNumber,
    studentId: r.studentId,
    fullName: r.fullName,
    guardianName: r.guardianName,
    idType: r.idType,
    idNumberMasked: maskId(decryptId(r.idNumberEncrypted), r.idType as IdType),
    countryResidence: r.countryResidence,
    email: r.email,
    mobile: r.mobile,
    institution: r.institution,
  }));

  res.status(200).json({ items, total: count, page, pageSize: PAGE_SIZE });
}

/** Shape-only check -- the server can't validate the encryption is
 *  well-formed (it never sees the passphrase or plaintext), so this just
 *  rejects an obviously-malformed body before it reaches the database. */
type ExamKeyInput = {
  pubkey: string;
  encryptedSecret: string;
  iv: string;
  kdfSalt: string;
  kdfIterations: number;
  version: number;
};
function isExamKeyInput(v: unknown): v is ExamKeyInput {
  if (!v || typeof v !== "object") return false;
  const k = v as Record<string, unknown>;
  return (
    typeof k.pubkey === "string" && k.pubkey.length >= 32 && k.pubkey.length <= 44 &&
    typeof k.encryptedSecret === "string" && k.encryptedSecret.length > 0 &&
    typeof k.iv === "string" && k.iv.length > 0 &&
    typeof k.kdfSalt === "string" && k.kdfSalt.length > 0 &&
    typeof k.kdfIterations === "number" && k.kdfIterations > 0 &&
    typeof k.version === "number"
  );
}

async function handlePost(req: VercelRequest, res: VercelResponse, pda: string) {
  const studentId = requireStudent(req);
  if (!studentId) return void res.status(401).json({ error: "not signed in" });

  // Required, not optional: the on-chain registration this request will
  // eventually produce (api/requests/prepare-register.ts) needs a real
  // candidate pubkey to bind, and there is no fallback identity anymore
  // (see rollNumber.ts's removed deriveStudentKeypair).
  const { examKey } = (req.body ?? {}) as { examKey?: unknown };
  if (!isExamKeyInput(examKey)) {
    return void res.status(400).json({ error: "a valid exam key envelope is required to join this test" });
  }

  const database = db();
  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, pda)).limit(1);
  if (!listing) return void res.status(404).json({ error: "this test has no open listing" });

  const now = new Date();
  // Registration has no separately configurable window -- it's simply open
  // until the exam's own scheduled start time (see fetchTestSessionStartTime's
  // doc comment).
  const startTime = await fetchTestSessionStartTime(pda);
  if (startTime !== null && now.getTime() >= startTime * 1000) {
    return void res.status(409).json({ error: "registration for this test has closed -- the exam has started" });
  }

  if (listing.capacitySeats !== null) {
    const [{ count }] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(joinRequests)
      .where(and(eq(joinRequests.testPda, pda), sql`${joinRequests.status} in ('pending', 'approved')`));
    if (count >= listing.capacitySeats) return void res.status(409).json({ error: "this test has no seats left" });
  }

  // Free-tier student cap. Same DB-only-count limitation the capacitySeats
  // check above already has (this counts joinRequests rows, not the
  // on-chain roster -- a creator registering students directly via
  // RegisterStudents.tsx never touches this table at all, so the two
  // counts can diverge). A true on-chain scan is technically possible
  // (see api/_solana.ts's fetchNextRollNumber) but sized for a handful of
  // teacher-initiated reads per exam, not one scan per prospective
  // student on a popular listed test -- this endpoint fires once per join
  // request, so it stays DB-only, same tradeoff already accepted here.
  const [usage] = await database.select({ maxStudents: testUsage.maxStudents }).from(testUsage).where(eq(testUsage.testPda, pda)).limit(1);
  if (usage?.maxStudents !== undefined && usage?.maxStudents !== null) {
    const [{ count }] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(joinRequests)
      .where(and(eq(joinRequests.testPda, pda), sql`${joinRequests.status} in ('pending', 'approved')`));
    if (count >= usage.maxStudents) {
      return void res.status(409).json({ error: `this test is on the Free plan, capped at ${usage.maxStudents} students -- the organizer needs to upgrade to register more` });
    }
  }

  try {
    // Both rows are keyed on (testPda, studentId) and neither means
    // anything without the other -- a join request with no exam key has
    // no candidate pubkey to ever register on-chain, and an exam key with
    // no join request is orphaned. db.batch() (see batch-register.ts's
    // own use of it) submits both as one atomic unit, so a failure on
    // either side leaves neither behind.
    const [[created]] = await database.batch([
      database.insert(joinRequests).values({ testPda: pda, studentId, status: "pending" }).returning({ id: joinRequests.id }),
      database.insert(studentExamKeys).values({
        studentId,
        testPda: pda,
        pubkey: examKey.pubkey,
        encryptedSecret: examKey.encryptedSecret,
        iv: examKey.iv,
        kdfSalt: examKey.kdfSalt,
        kdfIterations: examKey.kdfIterations,
        version: examKey.version,
      }),
    ]);

    await database.insert(auditLog).values({
      actorType: "student", actorId: studentId, action: "request_submitted", testPda: pda, studentId,
    });

    res.status(201).json({ id: created.id });
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "23505") {
      res.status(409).json({ error: "you've already requested to join this test" });
      return;
    }
    throw err;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const pda = pdaFromReq(req);
  if (!pda) {
    res.status(400).json({ error: "missing test pda" });
    return;
  }
  if (req.method === "GET") return handleGet(req, res, pda);
  if (req.method === "POST") return handlePost(req, res, pda);
  res.status(405).json({ error: "method not allowed" });
}
