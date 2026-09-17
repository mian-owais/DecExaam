import { pgTable, text, timestamp, uuid, integer, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import type { IdType } from "../idFormat.js";
import type { Tier } from "../pricingRules.js";

/**
 * Persistent student accounts -- separate from the wallet-less, per-test
 * "taker" identity in studentIdentity.ts/rollNumber.ts. A student signs up
 * once here and can request to join any number of tests; the ID number
 * captured at signup is the same value later hashed (see rollNumber.ts's
 * hashCnic) when a teacher actually registers them on-chain for a specific
 * test, so it's never re-entered.
 */
/**
 * Candidate|Editor|Admin -- a real, persisted account-level permission,
 * distinct from role.tsx's `Role` ("creator"|"taker"), which is an
 * unauthenticated, localStorage-only UI preference for which sidebar a
 * wallet-connected visitor sees. Named `AccountRole` specifically to avoid
 * being confused with that unrelated export.
 *
 * Every candidate is a `students` row already (self-registered via
 * api/auth/[action].ts's `register` action) -- Editor/Admin is a
 * promotion of an existing account, never a separate identity, so there
 * is deliberately no new users table here (see requirement to reuse the
 * existing auth system rather than duplicate it).
 */
export const ACCOUNT_ROLES = ["candidate", "editor", "admin"] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export const students = pgTable("students", {
  id: uuid("id").primaryKey().defaultRandom(),
  fullName: text("full_name").notNull(),
  guardianName: text("guardian_name").notNull(),
  // Drives which ID-type label a student sees (idFormat.ts's
  // idLabelForCountry) and shown/filterable in the teacher's request table
  // -- the only piece of a student's location DecExam actually uses.
  countryResidence: text("country_residence").notNull(),
  idType: text("id_type").$type<IdType>().notNull(),
  // AES-256-GCM ciphertext (iv:tag:data, base64) -- see api/_crypto.ts.
  // Decrypted server-side only when computing the on-chain cnic_hash;
  // never returned to any client response in full (see idMask.ts).
  idNumberEncrypted: text("id_number_encrypted").notNull(),
  // sha256(pepper + normalized ID) -- lets the DB reject a second account
  // signing up with the same national ID/passport without ever storing or
  // querying the plaintext (see api/_crypto.ts's idLookupHash).
  idNumberHash: text("id_number_hash").notNull(),
  email: text("email").notNull(),
  mobile: text("mobile").notNull(),
  institution: text("institution").notNull(),
  passwordHash: text("password_hash").notNull(),
  // Never embedded in the session JWT (see api/_auth.ts's requireStudent,
  // which still returns only the id) -- every role-gated endpoint re-reads
  // this column fresh on each request, so a promotion or demotion takes
  // effect immediately without forcing the affected account to log out
  // and back in.
  role: text("role").$type<AccountRole>().notNull().default("candidate"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("students_email_idx").on(t.email),
  uniqueIndex("students_id_hash_idx").on(t.idNumberHash),
]);

export const CREATOR_STATUSES = ["pending", "approved", "rejected", "removed"] as const;
export type CreatorStatus = (typeof CREATOR_STATUSES)[number];

/**
 * A test creator's identity IS their wallet -- there's no email/password
 * account underneath (unlike students), so this is keyed on `wallet`
 * (base58 pubkey), only ever written server-side after the caller has
 * proven control of it via requireTeacherWallet (api/_walletAuth.ts's
 * Sign-In-with-Solana check), never trusted from the client directly.
 *
 * Every profile field is nullable, unlike students' equivalents: a wallet
 * already creating tests before this table existed is grandfathered in
 * as `approved` with no submitted profile at all (see the migration that
 * introduces this table) rather than being locked out retroactively. A
 * genuinely self-registered creator fills all of them, mirroring
 * StudentRegister.tsx's own form/crypto (encryptId/idLookupHash in
 * api/_crypto.ts) field for field.
 */
export const creators = pgTable("creators", {
  id: uuid("id").primaryKey().defaultRandom(),
  wallet: text("wallet").notNull(),
  fullName: text("full_name"),
  guardianName: text("guardian_name"),
  countryResidence: text("country_residence"),
  idType: text("id_type").$type<IdType>(),
  idNumberEncrypted: text("id_number_encrypted"),
  idNumberHash: text("id_number_hash"),
  email: text("email"),
  mobile: text("mobile"),
  institution: text("institution"),
  status: text("status").$type<CreatorStatus>().notNull().default("pending"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  // Which ADMIN acted -- admins are students-table rows (AccountRole
  // "admin"), a completely different table from the creator being
  // decided on here.
  // SET NULL, not CASCADE -- deleting the admin who made a decision must
  // never delete the creator row it was made about. Losing "which admin"
  // is an acceptable gap; losing the creator's own approval history is not.
  decidedByStudentId: uuid("decided_by_student_id").references(() => students.id, { onDelete: "set null" }),
  rejectionReason: text("rejection_reason"),
  // Lifetime count against FREE_MAX_TESTS (src/pricingRules.ts), never
  // reset. Consumed atomically in api/auth/[action].ts's handleRecordTest
  // -- see testUsage below for the record this actually counts against.
  freeTestsUsed: integer("free_tests_used").notNull().default(0),
}, (t) => [
  uniqueIndex("creators_wallet_idx").on(t.wallet),
  uniqueIndex("creators_id_hash_idx").on(t.idNumberHash),
]);

/**
 * One mandatory row per on-chain test, regardless of tier -- deliberately
 * separate from testListings (which only exists for a test whose creator
 * checked "list this test publicly" in CreateSession.tsx, an optional
 * marketing-metadata table). This is what free-tier quota tracking and
 * the free-tier student cap actually hang off, so it has to exist for
 * every test, listed or not. Written once, immediately after a test's
 * on-chain initializeTestSession call succeeds (api/auth/[action].ts's
 * handleRecordTest), and never edited afterward.
 */
export const testUsage = pgTable("test_usage", {
  testPda: text("test_pda").primaryKey(),
  createdByWallet: text("created_by_wallet").notNull(),
  tier: text("tier").$type<Tier>().notNull(),
  mcqCount: integer("mcq_count").notNull(),
  // null = unlimited (paid tiers) -- mirrors testListings.capacitySeats's
  // own null-means-unlimited convention. 10 for a free-tier test.
  maxStudents: integer("max_students"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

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
  // CASCADE: a deleted account's own join-request history is personal
  // data with no other reader -- see the doc comment on Admin's full
  // account deletion (api/auth/[action].ts's handleDeleteUser) for why
  // this differs from blog_posts.authorId below.
  studentId: uuid("student_id").notNull().references(() => students.id, { onDelete: "cascade" }),
  status: text("status").$type<RequestStatus>().notNull().default("pending"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decidedByWallet: text("decided_by_wallet"),
  rollNumber: integer("roll_number"),
  registrationTxSig: text("registration_tx_sig"),
  rejectionReason: text("rejection_reason"),
}, (t) => [uniqueIndex("join_requests_test_student_idx").on(t.testPda, t.studentId)]);

/**
 * One row per (student, test) -- the real, account-bound signing key that
 * replaces the old `sha256(testSession || rollNumber)`-derived identity
 * (rollNumber.ts's removed `deriveStudentKeypair`). The keypair itself is
 * generated in the student's own browser at join-request time and never
 * leaves it in plaintext: `encryptedSecret` is the 32-byte ed25519 seed
 * sealed with AES-256-GCM under a key derived (PBKDF2) from a passphrase
 * only the student holds. This server stores the envelope only -- never
 * the passphrase, never a decrypted key -- so a database compromise alone
 * cannot reconstruct anyone's exam identity, and there is deliberately no
 * server-side recovery path (see examKeyVault.ts's own doc comment).
 *
 * `pubkey` is written into the on-chain `StudentRegistration.candidate`
 * field at approval time (api/requests/prepare-register.ts), which is why
 * it has to exist *before* a teacher approves -- generated when the
 * student submits their join request, not after.
 */
export const studentExamKeys = pgTable("student_exam_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  // CASCADE: same reasoning as joinRequests.studentId above -- this is
  // personal key material with no other reader once the account is gone.
  studentId: uuid("student_id").notNull().references(() => students.id, { onDelete: "cascade" }),
  testPda: text("test_pda").notNull(),
  pubkey: text("pubkey").notNull(),
  // AES-256-GCM ciphertext (base64) of the 32-byte ed25519 seed.
  encryptedSecret: text("encrypted_secret").notNull(),
  // 12-byte AES-GCM nonce (base64) -- see examKeyVault.ts.
  iv: text("iv").notNull(),
  // 16-byte PBKDF2 salt (base64).
  kdfSalt: text("kdf_salt").notNull(),
  kdfIterations: integer("kdf_iterations").notNull(),
  // Envelope format version -- lets a future KDF/cipher change (e.g.
  // Argon2id) coexist with rows sealed under this one, distinguished by
  // this column rather than by guessing from field shape.
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex("student_exam_keys_student_test_idx").on(t.studentId, t.testPda)]);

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
  // CASCADE -- same reasoning as joinRequests.studentId above.
  studentId: uuid("student_id").notNull().references(() => students.id, { onDelete: "cascade" }),
  message: text("message").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const BLOG_POST_STATUSES = ["draft", "published", "unpublished"] as const;
export type BlogPostStatus = (typeof BLOG_POST_STATUSES)[number];

/**
 * A blog post authored by an editor or admin account (students.role).
 * "unpublished" is kept distinct from "draft": it means a post was live
 * and was deliberately taken down, versus never having been published at
 * all -- the admin blog-management tabs (all/drafts/published/
 * unpublished) need to tell those two apart, and a reader who bookmarked
 * the slug of an unpublished post gets a different (still-existed-once)
 * story than one who bookmarked a draft that was never public.
 *
 * publishedAt is set once, the first time a post transitions to
 * "published", and is never cleared by a later unpublish/republish -- it
 * records the post's original publish date, matching ordinary CMS
 * behaviour rather than treating unpublish as if it never happened.
 */
export const blogPosts = pgTable("blog_posts", {
  id: uuid("id").primaryKey().defaultRandom(),
  // SEO-friendly, unique, lowercase-kebab -- the stable, shareable,
  // canonical /blog/:slug URL, independent of the row's id.
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  excerpt: text("excerpt"),
  // Markdown source, rendered client-side through a sanitizing renderer
  // (see src/markdown.ts) -- never trusted or rendered as raw HTML on the
  // server, and never stored pre-rendered.
  bodyMarkdown: text("body_markdown").notNull(),
  // "store://<sha256hex>" -- the same content-addressed convention
  // storage.ts already uses for the encrypted question paper, reusing the
  // existing Vercel Blob-backed endpoint (api/storage/[key].ts) rather
  // than adding a second image host.
  featuredImageUri: text("featured_image_uri"),
  status: text("status").$type<BlogPostStatus>().notNull().default("draft"),
  // Deliberately NO onDelete behavior (default RESTRICT) -- unlike
  // joinRequests/notifications above, a post is public, potentially
  // published content, not personal data. Full account deletion
  // (handleDeleteUser) is required to fail with a clear error while an
  // Editor/Admin still has authored posts, rather than silently
  // cascading their content away or leaving orphaned rows.
  authorId: uuid("author_id").notNull().references(() => students.id),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // Not auto-managed by Drizzle -- every mutating handler in
  // api/blog/[action].ts explicitly sets this in its `.set({...})` call,
  // matching this schema's existing style of no ORM-level triggers.
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("blog_posts_slug_idx").on(t.slug),
]);
