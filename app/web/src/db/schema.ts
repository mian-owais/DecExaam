import { pgTable, text, timestamp, uuid, integer, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import type { IdType } from "../idFormat.js";

/**
 * Persistent student accounts -- separate from the wallet-less, per-test
 * "taker" identity in studentIdentity.ts/rollNumber.ts. A student signs up
 * once here and can request to join any number of tests; the ID number
 * captured at signup is the same value later hashed (see rollNumber.ts's
 * hashCnic) when a teacher actually registers them on-chain for a specific
 * test, so it's never re-entered.
 */
export const students = pgTable("students", {
  id: uuid("id").primaryKey().defaultRandom(),
  fullName: text("full_name").notNull(),
  guardianName: text("guardian_name").notNull(),
  gender: text("gender").notNull(),
  dob: text("dob").notNull(),
  nationality: text("nationality").notNull(),
  countryResidence: text("country_residence").notNull(),
  provinceState: text("province_state").notNull(),
  city: text("city").notNull(),
  address: text("address").notNull(),
  idType: text("id_type").$type<IdType>().notNull(),
  // AES-256-GCM ciphertext (iv:tag:data, base64) -- see api/_crypto.ts.
  // Decrypted server-side only when computing the on-chain cnic_hash;
  // never returned to any client response in full (see idMask.ts).
  idNumberEncrypted: text("id_number_encrypted").notNull(),
  // sha256(pepper + normalized ID) -- lets the DB reject a second account
  // signing up with the same national ID/passport without ever storing or
  // querying the plaintext (see api/_crypto.ts's idLookupHash).
  idNumberHash: text("id_number_hash").notNull(),
  idExpiry: text("id_expiry"),
  email: text("email").notNull(),
  mobile: text("mobile").notNull(),
  altMobile: text("alt_mobile"),
  institution: text("institution").notNull(),
  educationLevel: text("education_level").notNull(),
  classGrade: text("class_grade").notNull(),
  externalStudentId: text("external_student_id"),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("students_email_idx").on(t.email),
  uniqueIndex("students_id_hash_idx").on(t.idNumberHash),
]);

/**
 * Discovery/marketing metadata for a test -- everything TestSession
 * (programs/decexam/src/state.rs) has no field for. Keyed by the on-chain
 * PDA (base58), one row per test, written right after initializeTestSession
 * succeeds. Never consulted for anything security- or scoring-relevant --
 * that's all on-chain.
 */
export const testListings = pgTable("test_listings", {
  testPda: text("test_pda").primaryKey(),
  title: text("title").notNull(),
  creatorOrgName: text("creator_org_name"),
  description: text("description"),
  eligibility: text("eligibility"),
  capacitySeats: integer("capacity_seats"), // null = unlimited
  // No separately configurable registration window -- it's simply open
  // until the exam's own on-chain start_time (see
  // api/_solana.ts's fetchTestSessionStartTime).
  allowCancellation: text("allow_cancellation").default("true").notNull(), // "true"/"false"
  createdByWallet: text("created_by_wallet").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "registration_closed",
  "cancelled",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/**
 * One row per student-x-test join request. The (test_pda, student_id)
 * unique index is what makes "no duplicate requests for the same test" a
 * database guarantee rather than just a UI check.
 */
export const joinRequests = pgTable("join_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  testPda: text("test_pda").notNull(),
  studentId: uuid("student_id").notNull().references(() => students.id),
  status: text("status").$type<RequestStatus>().notNull().default("pending"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decidedByWallet: text("decided_by_wallet"),
  rollNumber: integer("roll_number"),
  registrationTxSig: text("registration_tx_sig"),
  rejectionReason: text("rejection_reason"),
}, (t) => [uniqueIndex("join_requests_test_student_idx").on(t.testPda, t.studentId)]);

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorType: text("actor_type").notNull(), // student | teacher | system
  actorId: text("actor_id").notNull(), // student uuid or teacher wallet
  action: text("action").notNull(), // request_submitted | approved | rejected | registered | cancelled
  testPda: text("test_pda").notNull(),
  studentId: uuid("student_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  studentId: uuid("student_id").notNull().references(() => students.id),
  message: text("message").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
