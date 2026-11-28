import { sql } from "drizzle-orm";
import { pgTable, text, timestamp, uuid, integer, bigint, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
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
 * (a `0x` address, stored lowercase -- see api/_ids.ts), only ever written
 * server-side after the caller has proven control of it via
 * requireTeacherWallet (api/_walletAuth.ts's signed-wallet-challenge
 * check), never trusted from the client directly.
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
  // White-label branding, both optional and both captured at registration
  // (CreatorRegister.tsx). Rendered on the two surfaces a candidate or an
  // outside reader actually keeps: the class result sheet
  // (ClassResultSheet.tsx) and the downloadable certificate
  // (certificateImage.ts). Blank on either falls back to DecExam's own
  // logo/wordmark, which is also what every grandfathered creator gets --
  // so this stays additive and no existing creator is changed by it.
  //
  // Distinct from `institution` above (KYC: which organization this person
  // belongs to) and from testListings.creatorOrgName (per-test marketing
  // copy). This one is the brand printed on outgoing documents, which is
  // why it lives on the creator rather than on each test.
  brandName: text("brand_name"),
  // "store://<sha256hex>" -- the same content-addressed convention
  // blogPosts.featuredImageUri uses, served by api/storage/[key].ts.
  // Never a third-party URL: certificateImage.ts has to fetch these bytes
  // to draw them onto a canvas, and an arbitrary remote host would be an
  // availability and (via canvas tainting) a correctness problem.
  brandLogoUri: text("brand_logo_uri"),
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
  // Admin-assigned, not chosen by the creator -- there is no picker for
  // this anywhere in the app (see AdminCreators.tsx). Every creator
  // starts at "free", including ones already approved before this column
  // existed -- an admin has to explicitly move anyone up to "extended".
  tier: text("tier").$type<Tier>().notNull().default("free"),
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
}, (t) => [
  // "every test by this creator" -- the admin creator view's own query,
  // and unindexed this is a sequential scan of every test ever made.
  index("test_usage_created_by_wallet_idx").on(t.createdByWallet),
]);

/**
 * Discovery/marketing metadata for a test -- everything TestSession
 * (programs/decexam/src/state.rs) has no field for. Keyed by the on-chain
 * session id (the contract's bytes32 as lowercase `0x` hex; the column is
 * still named for the PDA it held on Solana, as every `test_pda` here
 * is), one row per test, written right after initializeTestSession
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
  // api/_evm.ts's fetchTestSessionStartTime).
  allowCancellation: text("allow_cancellation").default("true").notNull(), // "true"/"false"
  createdByWallet: text("created_by_wallet").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  // Same reason as test_usage's: the admin unlist deletes by wallet.
  index("test_listings_created_by_wallet_idx").on(t.createdByWallet),
]);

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
}, (t) => [
  uniqueIndex("join_requests_test_student_idx").on(t.testPda, t.studentId),
  // The unique index above leads with test_pda, so it cannot serve the
  // student's own "my requests" list (api/students/[action].ts:29), which
  // filters on student_id alone and is polled by every signed-in student.
  // Postgres scans a (student_id, requested_at) index backwards for the
  // DESC order, so no explicit DESC is needed.
  index("join_requests_student_requested_idx").on(t.studentId, t.requestedAt),
]);

/**
 * A creator-chosen, human-facing roll number for one (test, on-chain roll
 * number) pair -- e.g. "9A-07" for a school that numbers by section. Purely
 * a display label: the on-chain identity a student's exam keypair is
 * derived from (rollNumber.ts's deriveStudentKeypair) stays the plain,
 * auto-assigned integer this table's `roll_number` column points at, so
 * this table can be wrong, missing, or edited after the fact with zero
 * effect on any already-registered student's ability to sit or reclaim
 * their exam. Written by RegisterStudents.tsx at registration time, read
 * back (via rollLabels.ts's displayRoll/resolveRollInput) everywhere a
 * roll number is shown to a human: the roster, results, the class result
 * sheet, and certificates.
 */
export const rollLabels = pgTable("roll_labels", {
  testPda: text("test_pda").notNull(),
  rollNumber: integer("roll_number").notNull(),
  label: text("label").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("roll_labels_test_roll_idx").on(t.testPda, t.rollNumber),
  // Searched by label value across every test, for the cross-session
  // login (api/tests/meta.ts's handleRollLabelSearch). The unique index
  // above leads with test_pda and so cannot serve a label-only filter.
  // On `lower(label)`, not `label`: the search is case-insensitive
  // (`WHERE lower(label) = lower($1)`), and a plain index on the column
  // cannot serve a call on it.
  index("roll_labels_label_lower_idx").on(sql`lower(${t.label})`),
]);

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorType: text("actor_type").notNull(), // student | teacher | system
  actorId: text("actor_id").notNull(), // student uuid or teacher wallet
  action: text("action").notNull(), // request_submitted | approved | rejected | registered | cancelled
  testPda: text("test_pda").notNull(),
  studentId: uuid("student_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  // Append-only and unbounded; api/tests/[pda]/audit.ts:38 filters on
  // test_pda, which was otherwise a sequential scan over the whole table.
  index("audit_log_test_created_idx").on(t.testPda, t.createdAt),
]);

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  // CASCADE -- same reasoning as joinRequests.studentId above.
  studentId: uuid("student_id").notNull().references(() => students.id, { onDelete: "cascade" }),
  message: text("message").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  // Polled by NotificationBell for every signed-in student
  // (api/students/[action].ts:42-44).
  index("notifications_student_created_idx").on(t.studentId, t.createdAt),
]);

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

/**
 * Wallet sign-in challenges that have already been spent.
 *
 * `verifyWalletSignature` (api/_walletAuth.ts) accepts any signature whose
 * embedded timestamp is within five minutes, which made a captured
 * signature replayable for the rest of that window -- and a teacher
 * session is what authorises the endpoint that decrypts student ID
 * numbers (api/tests/[pda]/requests.ts). Verifying the signature proves
 * possession of the key; it does not prove the holder is the one
 * presenting it now.
 *
 * One row per accepted `(wallet, timestamp_ms)`. The unique index is the
 * whole mechanism: a replay is an insert conflict, so "has this been used"
 * is answered by the database rather than by a check-then-act that two
 * concurrent requests could both pass. Rows are disposable -- anything
 * older than the challenge TTL can no longer be replayed on timestamp
 * grounds alone, so `pruneExpiredWalletChallenges` deletes them.
 */
export const usedWalletChallenges = pgTable("used_wallet_challenges", {
  wallet: text("wallet").notNull(),
  // Milliseconds, as signed by the client. `bigint` rather than
  // `timestamp` because this must compare byte-identically to the value
  // inside the signed message, not to a value Postgres has re-interpreted
  // through a timezone.
  timestampMs: bigint("timestamp_ms", { mode: "number" }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("used_wallet_challenges_idx").on(t.wallet, t.timestampMs),
  // Serves the prune sweep, which filters on age alone.
  index("used_wallet_challenges_used_at_idx").on(t.usedAt),
]);

/**
 * One student's exam code for one test: the credential that makes a
 * roll number insufficient to act as them.
 *
 * Keyed on `(test_pda, roll_number)` like `roll_labels` above, and
 * deliberately NOT on `students.id`. Teacher-typed and CSV-imported
 * students have no Postgres account at all -- they exist only as an
 * on-chain `StudentRegistration` -- and they need codes exactly as much
 * as the self-service population does. Keying on the account would have
 * left the larger group unable to sit an exam.
 *
 * `code_encrypted` is AES-256-GCM (api/_crypto.ts's `encryptExamCode`)
 * under `EXAM_CODE_ENCRYPTION_KEY`. Encrypted and not hashed because the
 * code is **recoverable by necessity**: it determines the candidate address
 * recorded at registration, so it cannot be rotated afterwards without
 * orphaning the student's on-chain paper. A teacher must therefore be
 * able to reprint a lost slip, and a student to re-read their own code --
 * neither is possible from a hash. The tradeoff is stated in
 * `encryptExamCode`'s own comment.
 *
 * Rows outlive the exam on purpose: a certificate can be verified long
 * afterwards, and a student re-deriving their wallet to check a published
 * result needs the same code they sat with.
 */
export const examCodes = pgTable("exam_codes", {
  testPda: text("test_pda").notNull(),
  rollNumber: integer("roll_number").notNull(),
  codeEncrypted: text("code_encrypted").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  // One code per seat. Also what makes issuing idempotent: a re-run of a
  // partly-failed registration batch conflicts rather than minting a
  // second code for a student who already has one -- which would derive a
  // different wallet and strand the first.
  uniqueIndex("exam_codes_test_roll_idx").on(t.testPda, t.rollNumber),
]);
