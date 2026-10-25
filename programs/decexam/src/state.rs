use anchor_lang::prelude::*;

/// Maximum number of multi-sig signers a TestSession can have
/// (e.g. exam board + independent auditor + host institution, with headroom).
pub const MAX_SIGNERS: usize = 5;

/// Maximum number of questions supported per TestSession. Only the ceiling
/// case pays for this -- `TestSession`/`CandidateSubmission` are sized to
/// each session's *actual* question count at creation (see
/// `TestSession::space_for`/`CandidateSubmission::space_for` below), not a
/// fixed worst case, so raising this doesn't cost anything for sessions
/// that use fewer questions than the new ceiling.
///
/// The real constraint on how high this can go: `init` creates the account
/// via a CPI from *this program* to the System Program (see
/// initialize_test_session.rs), and a CPI-driven account size increase is
/// bounded by `MAX_PERMITTED_DATA_INCREASE` (10,240 bytes) -- a much
/// smaller, and easily conflated, limit than the System Program's own
/// top-level `create_account` cap (`MAX_PERMITTED_DATA_LENGTH`, 10 MiB),
/// which only applies when a transaction calls System Program directly,
/// not via another program's CPI. `TestSession`'s worst case (`MAX_SIGNERS`
/// signers, a full-length name and URI, `MAX_QUESTIONS` questions) must
/// stay under that 10,240-byte figure -- verified empirically, not just by
/// this formula, in `tests/account_size_limits.rs`, since sizing math alone
/// already proved unreliable here once (a fresh 200-question account was
/// briefly tried and failed for real on LiteSVM before this comment and the
/// constant below were corrected). At `MAX_QUESTIONS = 120` the worst case
/// is 8,207 bytes -- a 2,033-byte (19.9%) margin below the limit.
pub const MAX_QUESTIONS: usize = 120;

/// Max bytes for a single normalized answer: an option index or true/false
/// flag is 1 byte; a fill-in-blank answer or a matching assignment is a
/// short trimmed/lowercased string or index list, capped here.
pub const MAX_ANSWER_BYTES: usize = 24;

/// Max number of accepted answer variants per question (e.g. a fill-in-blank
/// question accepting both "colour" and "color").
pub const MAX_ACCEPTED_PER_QUESTION: usize = 2;

/// A max-length URI pointing at off-chain (IPFS/Arweave/...) content.
pub const MAX_URI_LEN: usize = 200;

/// Max bytes for a registered student's display name.
pub const MAX_STUDENT_NAME_LEN: usize = 64;

/// Max bytes for a session's human-readable display name.
pub const MAX_SESSION_NAME_LEN: usize = 80;

#[account]
#[derive(InitSpace)]
pub struct TestSession {
    /// The institution / teacher / test authority that created this session.
    pub authority: Pubkey,

    /// Human-readable name the authority gives this session at creation
    /// (e.g. "Grade 10 Midterm -- Physics"), so students picking a session
    /// to join see something meaningful instead of a raw pubkey. Purely
    /// cosmetic -- nothing on-chain keys off it.
    #[max_len(MAX_SESSION_NAME_LEN)]
    pub name: String,

    /// The set of pubkeys authorized to approve the multi-sig unlock
    /// (e.g. subject teacher, exam coordinator, district education office).
    #[max_len(MAX_SIGNERS)]
    pub signers: Vec<Pubkey>,

    /// Number of approvals required before the session can unlock (e.g. 2-of-3).
    pub threshold: u8,

    /// Signers who have already approved the unlock.
    #[max_len(MAX_SIGNERS)]
    pub approvals: Vec<Pubkey>,

    /// Unix timestamp before which the session cannot unlock, even if the
    /// approval threshold has already been met. Also the start of the
    /// shared exam window once unlocked.
    pub start_time: i64,

    /// Flipped to true once threshold + start_time conditions are both met.
    pub is_unlocked: bool,

    /// Total number of questions in this test.
    pub question_count: u8,

    /// Length (in seconds) of the exam window, starting at `start_time`.
    /// Every candidate shares the same `start_time..start_time+duration_seconds`
    /// window -- there is no per-question pacing; once unlocked, every
    /// question is available to answer (in any order) until the window
    /// closes or a candidate submits early.
    pub duration_seconds: i64,

    /// sha256 of the off-chain *plaintext* question paper -- prompts,
    /// options/blanks/pairs, no correct answers -- computed before
    /// encryption. Checked client-side against the decrypted paper once
    /// `content_key_revealed`, proving it wasn't swapped after creation.
    pub questions_content_hash: [u8; 32],

    /// Off-chain pointer (IPFS/Arweave/...) to the *encrypted* question
    /// paper. Confidentiality comes from `questions_decryption_key` being
    /// withheld until `reveal_content_key`, not from access control on the
    /// storage layer itself -- ciphertext at this URI is safe to serve to
    /// anyone at any time.
    #[max_len(MAX_URI_LEN)]
    pub questions_uri: String,

    /// sha256(content_key), committed at creation time. `content_key` is an
    /// AES-256-GCM key generated client-side and known only to the creator's
    /// browser (see paperKeyStore.ts) until `reveal_content_key`, which
    /// verifies the revealed key against this commitment before publishing
    /// it on-chain. Same commit-reveal shape as `answer_key_commitment`,
    /// gating access to the question paper the same way that field gates
    /// access to the answer key.
    pub content_key_commitment: [u8; 32],

    /// The AES-256-GCM key needed to decrypt the question paper at
    /// `questions_uri`. Zeroed/meaningless until `content_key_revealed`.
    pub questions_decryption_key: [u8; 32],

    /// Whether `questions_decryption_key` has been revealed and verified
    /// against `content_key_commitment`. Gates client access to the
    /// question paper the same way `key_revealed` gates access to the
    /// answer key.
    pub content_key_revealed: bool,

    /// sha256(borsh(answer_key_table) || salt), committed at creation time,
    /// long before any candidate can see the questions. Proves the key was
    /// fixed in advance once it is later revealed and checked.
    pub answer_key_commitment: [u8; 32],

    /// Populated incrementally by `reveal_answer_key` once the exam has
    /// ended; one entry per question, each holding the accepted normalized
    /// answer(s) for that question. Empty until reveal begins.
    #[max_len(MAX_QUESTIONS)]
    pub revealed_answer_key: Vec<QuestionAnswerKey>,

    /// Whether the answer key has been fully revealed and verified against
    /// `answer_key_commitment`.
    pub key_revealed: bool,

    /// Signers (from `signers`) who have approved revealing the answer key.
    /// Independent from `approvals` (which is permanently consumed by the
    /// unlock decision and can't be reused here) -- `reveal_answer_key` is
    /// the single most sensitive action in the program, so it gets its own
    /// threshold-gated approval, checked against the same `signers`/
    /// `threshold` as unlock.
    #[max_len(MAX_SIGNERS)]
    pub reveal_approvals: Vec<Pubkey>,

    /// The salt used in `answer_key_commitment = sha256(borsh(revealed_answer_key)
    /// || salt)`, persisted once reveal completes and the hash check passes.
    /// Zeroed/meaningless before `key_revealed`. Stored so anyone can
    /// independently recompute and verify the commitment afterward without
    /// digging through transaction history for the `reveal_answer_key` call
    /// that originally carried it.
    pub salt: [u8; 32],

    /// Current lifecycle stage of the exam.
    pub status: TestStatus,

    /// Max bytes any single answer in this session's key/submissions may
    /// use, computed client-side at creation as the true longest accepted
    /// answer across the whole key (mcq/trueFalse are always exactly 1 byte
    /// -- see `canonicalizeAnswer` in answerKey.ts -- so an all-mcq/
    /// trueFalse exam gets `answer_byte_cap = 1`), capped at
    /// `MAX_ANSWER_BYTES`. Replaces the flat `MAX_ANSWER_BYTES` ceiling
    /// every question previously paid for regardless of its actual type --
    /// this is by far the largest lever on `CandidateSubmission`'s
    /// (student-paid) rent, and a secondary one on this account's own
    /// `revealed_answer_key` term below.
    pub answer_byte_cap: u8,

    /// PDA bump.
    pub bump: u8,
}

impl TestSession {
    /// Exact rent-exempt space for a session with `num_signers` signers,
    /// `question_count` questions, and `answer_byte_cap` max bytes per
    /// answer, instead of `8 + TestSession::INIT_SPACE` (which reserves
    /// room for the compile-time ceilings `MAX_SIGNERS`/`MAX_QUESTIONS`/
    /// `MAX_ANSWER_BYTES` on *every* session regardless of how many/how
    /// large it actually needs). `revealed_answer_key` is the dominant term
    /// here at the ceiling case, so a session with fewer questions or a
    /// smaller answer-byte-cap (the common case) pays proportionally far
    /// less rent. `approvals` and `reveal_approvals` are sized to
    /// `num_signers`, not `MAX_SIGNERS`, since neither can ever hold more
    /// entries than there are signers to approve.
    ///
    /// Every fixed-size field below is a literal Rust type size (`Pubkey` =
    /// 32, `i64`/`[u8; 32]` = 8/32, etc.); every variable-length field uses
    /// its true Borsh encoding (a 4-byte length prefix plus contents). This
    /// has been checked byte-for-byte against `8 + TestSession::INIT_SPACE`
    /// at `num_signers = MAX_SIGNERS`, `question_count = MAX_QUESTIONS`,
    /// `answer_byte_cap = MAX_ANSWER_BYTES`, `name_len = MAX_SESSION_NAME_LEN`,
    /// `uri_len = MAX_URI_LEN`, so it can't silently drift from the ceiling
    /// case Anchor itself verifies at compile time.
    pub fn space_for(
        num_signers: usize,
        question_count: u8,
        answer_byte_cap: u8,
        name_len: usize,
        uri_len: usize,
    ) -> usize {
        let answer_key_entry_size = 4 + MAX_ACCEPTED_PER_QUESTION * (4 + answer_byte_cap as usize);
        8 // discriminator
            + 32 // authority
            + (4 + name_len) // name
            + (4 + num_signers * 32) // signers
            + 1 // threshold
            + (4 + num_signers * 32) // approvals
            + 8 // start_time
            + 1 // is_unlocked
            + 1 // question_count
            + 8 // duration_seconds
            + 32 // questions_content_hash
            + (4 + uri_len) // questions_uri
            + 32 // content_key_commitment
            + 32 // questions_decryption_key
            + 1 // content_key_revealed
            + 32 // answer_key_commitment
            + (4 + (question_count as usize) * answer_key_entry_size) // revealed_answer_key
            + 1 // key_revealed
            + (4 + num_signers * 32) // reveal_approvals
            + 32 // salt
            + 1 // status
            + 1 // answer_byte_cap
            + 1 // bump
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Debug)]
pub struct QuestionAnswerKey {
    #[max_len(MAX_ACCEPTED_PER_QUESTION, MAX_ANSWER_BYTES)]
    pub accepted: Vec<Vec<u8>>,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, PartialEq, Eq, Debug)]
pub enum TestStatus {
    /// Session created, multi-sig approvals still being collected.
    Created,
    /// Threshold + start_time conditions met; the exam window is open and
    /// candidates may answer any question until it closes.
    Unlocked,
    /// The exam window has closed (time elapsed); answers are final.
    Ended,
    /// Answer key revealed and verified; submissions can now be scored.
    Completed,
}

/// One per (test_session, roll_number), PDA-seeded on the roll number so
/// `init` itself enforces "unique roll number" -- a second registration at
/// the same number simply fails, no extra bookkeeping needed. Does *not*
/// store the student's pubkey: the candidate's actual signing keypair is
/// derived client-side, deterministically, from
/// `sha256(test_session || roll_number)`, so the same roll number always
/// reconstructs the same identity on any device with nothing to look up.
/// This account exists purely as an authority-controlled allow-list --
/// "is this roll number registered for this test" -- and for the display
/// name. Note the resulting identity's only credential is the roll number
/// itself; anyone who knows or guesses a registered roll number can act as
/// that student. Fine for a classroom testing tool, not a substitute for
/// real per-student authentication in a higher-stakes deployment.
#[account]
#[derive(InitSpace)]
pub struct StudentRegistration {
    pub test_session: Pubkey,

    pub roll_number: u32,

    #[max_len(MAX_STUDENT_NAME_LEN)]
    pub name: String,

    /// PDA bump.
    pub bump: u8,
}

impl StudentRegistration {
    /// Exact rent-exempt space for a registration whose name is `name_len`
    /// bytes, instead of `8 + StudentRegistration::INIT_SPACE` (which always
    /// reserves `MAX_STUDENT_NAME_LEN` regardless of the actual name). Paid
    /// once per registered student by the creator, so this is a real, if
    /// modest, per-student saving. Checked against `8 +
    /// StudentRegistration::INIT_SPACE` at `name_len = MAX_STUDENT_NAME_LEN`
    /// (145 bytes).
    pub fn space_for(name_len: usize) -> usize {
        8 // discriminator
            + 32 // test_session
            + 4 // roll_number
            + (4 + name_len) // name
            + 1 // bump
    }
}


#[account]
#[derive(InitSpace)]
pub struct CandidateSubmission {
    /// The candidate who owns this submission.
    pub candidate: Pubkey,

    /// The TestSession this submission belongs to.
    pub test_session: Pubkey,

    /// One entry per question, holding the candidate's normalized answer
    /// for that question (empty = unanswered). Upserted by question index,
    /// so a candidate may revisit and change an answer freely until locked.
    #[max_len(MAX_QUESTIONS, MAX_ANSWER_BYTES)]
    pub answers: Vec<Vec<u8>>,

    /// Seconds since `TestSession.start_time` of the most recent submission
    /// for each question, used to cross-reference against camera/
    /// invigilation footage if a timing anomaly is flagged. Relative to
    /// `start_time` (not a raw unix timestamp) so it fits in `u32` instead
    /// of `i64` -- an exam window measured in years, not seconds, would be
    /// needed to overflow this, comfortably beyond any real exam duration.
    #[max_len(MAX_QUESTIONS)]
    pub timestamps: Vec<u32>,

    /// True once the candidate has clicked "submit test" or the exam
    /// window has closed -- either way, no further answer changes are
    /// accepted for this submission.
    pub locked: bool,

    /// Number of correct answers, populated by `score_submission`.
    pub score: u16,

    /// Whether this submission has already been scored.
    pub scored: bool,

    /// PDA bump.
    pub bump: u8,
}

impl CandidateSubmission {
    /// Exact rent-exempt space for a submission scoped to `question_count`
    /// questions and `answer_byte_cap` max bytes per answer, instead of
    /// `8 + CandidateSubmission::INIT_SPACE` (which always reserves room
    /// for `MAX_QUESTIONS` questions at the full `MAX_ANSWER_BYTES` each).
    /// This is paid by *every student*, so of all the sizes in this program
    /// it's the single largest source of avoidable rent -- a session with
    /// fewer questions and/or a smaller answer-byte-cap than the ceiling
    /// (the common case; an all-mcq/trueFalse exam needs `answer_byte_cap
    /// = 1`, not 24) now costs each student proportionally less, not the
    /// worst case every time. `timestamps` is `u32` (seconds since
    /// `TestSession.start_time`), not `i64`, halving its own contribution.
    pub fn space_for(question_count: u8, answer_byte_cap: u8) -> usize {
        let q = question_count as usize;
        8 // discriminator
            + 32 // candidate
            + 32 // test_session
            + (4 + q * (4 + answer_byte_cap as usize)) // answers
            + (4 + q * 4) // timestamps (u32)
            + 1 // locked
            + 2 // score
            + 1 // scored
            + 1 // bump
    }

    /// Fills a freshly-allocated submission, and does nothing to one that
    /// already holds answers.
    ///
    /// `init_if_needed` zeroes the account but cannot populate it, and
    /// `answers`/`timestamps` have to be sized to this session before
    /// anything can be written by index. Both entry points a candidate can
    /// reach first -- writing an answer, or locking an empty paper -- need
    /// this, and they carried a verbatim copy each until it was lifted
    /// here. `candidate == Pubkey::default()` is the "still zeroed" test,
    /// which is sound because a real candidate key can never be the
    /// default.
    pub fn init_if_fresh(&mut self, candidate: Pubkey, test_session: Pubkey, question_count: u8, bump: u8) {
        if self.candidate != Pubkey::default() {
            return;
        }
        self.candidate = candidate;
        self.test_session = test_session;
        self.answers = vec![Vec::new(); question_count as usize];
        self.timestamps = vec![0; question_count as usize];
        self.locked = false;
        self.score = 0;
        self.scored = false;
        self.bump = bump;
    }
}

/// A lightweight, non-transferable on-chain completion record -- not an SPL
/// token/NFT, just a PDA an authority issues once a candidate's submission
/// is scored. One per (test_session, candidate); the PDA's `init` makes
/// double-issuance for the same candidate impossible by construction.
/// Deliberately doesn't duplicate the candidate's name/roll number (already
/// on `StudentRegistration`, keyed by roll number) or the answer key -- it
/// only records the fact and result of completion.
#[account]
#[derive(InitSpace)]
pub struct Certificate {
    pub test_session: Pubkey,

    pub candidate: Pubkey,

    /// Copied from `CandidateSubmission.score` at issuance time.
    pub score: u16,

    /// Copied from `TestSession.question_count` at issuance time, so the
    /// certificate is self-contained (doesn't require re-fetching the
    /// session to know the denominator, e.g. after the session is pruned
    /// or in an offline verification context).
    pub question_count: u8,

    /// On-chain timestamp when the certificate was issued.
    pub issued_at: i64,

    /// PDA bump.
    pub bump: u8,
}

/* ---------------------------------------------------------------------- */
/* v2 layouts                                                              */
/* ---------------------------------------------------------------------- */

/// Who paid the rent on an account, so a close can give it back to them.
///
/// Refund routing is the one place a bug moves real money without anyone
/// noticing. Pay rent from a DecExam relayer and refund the creator, and
/// every test quietly drains the treasury into customer wallets; pay from
/// the creator and refund the relayer, and DecExam pockets its customers'
/// deposits. v1 already has the smaller version of this bug, which is why
/// `self_register_student` is gone.
///
/// This is one byte rather than a stored `Pubkey` because a close already
/// has every candidate address in scope: `close_candidate` must load the
/// session (for the dispute window) and the submission, so
/// `session.authority`, `session.rent_payer` and `submission.candidate`
/// are all on hand and the discriminant just picks between them. A
/// `Pubkey` field would re-record 32 bytes per student of information the
/// instruction already holds.
///
/// It cannot name an arbitrary fourth payer. Add a variant if one appears
/// -- do not reach for a raw pubkey and lose the invariant that every
/// refund target is one the program can independently verify.
#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, PartialEq, Eq, Debug)]
pub enum RentPayerKind {
    /// The creator's own wallet paid, as in an unsponsored test.
    Authority,
    /// `TestSessionV2.rent_payer` paid -- today, DecExam's relayer.
    Sponsor,
    /// The candidate paid for their own account.
    Candidate,
}

impl RentPayerKind {
    /// Resolves to the address the rent must go back to.
    ///
    /// Takes the three candidates explicitly rather than reading accounts,
    /// so it stays a pure function the unit tests can exhaust.
    pub fn refund_target(self, authority: Pubkey, sponsor: Pubkey, candidate: Pubkey) -> Pubkey {
        match self {
            RentPayerKind::Authority => authority,
            RentPayerKind::Sponsor => sponsor,
            RentPayerKind::Candidate => candidate,
        }
    }
}

/// The exam's permanent record.
///
/// Unlike v1 this is never closable once unlocked: it carries the results
/// root every certificate verifies against, and at ~0.004 SOL it is the
/// cheapest thing in the design to keep forever. Everything else a test
/// creates is temporary and refundable.
///
/// Separate type, not a new field on `TestSession`. Anchor derives an
/// account's 8-byte discriminator from its struct *name*, so adding a
/// field to `TestSession` would leave old and new accounts sharing one
/// discriminator: `Account<TestSession>` would accept a v1 account and
/// then fail inside Borsh, or -- worse -- decode it into garbage if the
/// length prefixes happened to line up. There is no realloc and no
/// migration path in this program, so those accounts could never be
/// repaired.
#[account]
#[derive(InitSpace)]
pub struct TestSessionV2 {
    /// Always 2. Sits at a fixed offset before any variable-length field,
    /// so a future v3 can branch on it without decoding the whole account.
    /// The discriminator is the real version switch; this is cheap
    /// insurance on top of it.
    pub layout_version: u8,

    pub authority: Pubkey,

    /// Who paid for this account, and the `Sponsor` target for every
    /// account created under this session. The session is the one account
    /// with no parent to read this from, so it stores the address itself.
    pub rent_payer: Pubkey,

    #[max_len(MAX_SESSION_NAME_LEN)]
    pub name: String,

    #[max_len(MAX_SIGNERS)]
    pub signers: Vec<Pubkey>,

    pub threshold: u8,

    /// One bit per entry in `signers`. v1 spent `4 + 32 * MAX_SIGNERS`
    /// bytes on a `Vec<Pubkey>` to record at most five booleans.
    pub approval_bitmap: u8,

    /// How many listed signers must `approve_reveal_v2` before the answer
    /// key can be revealed. Independent of `threshold`, which gates only
    /// the unlock.
    ///
    /// Revealing the key is the most sensitive action in the program --
    /// after it lands, every answer is public and scoring is mechanical --
    /// so it gets its own gate rather than riding on the unlock's. v1
    /// documented such a gate but never enforced one (`approve_reveal`
    /// recorded approvals that nothing ever read), and the first cut of v2
    /// dropped the instruction entirely. Set it to 1 for a solo teacher
    /// and nothing changes for them; an institution can require several.
    pub reveal_threshold: u8,

    /// One bit per entry in `signers`, as `approval_bitmap` is for the
    /// unlock. Separate so approving an unlock is never mistaken for
    /// consenting to a reveal.
    pub reveal_approval_bitmap: u8,

    pub start_time: i64,
    pub is_unlocked: bool,
    pub question_count: u8,

    /// Bounded to `MAX_DURATION_SECONDS` at init so elapsed time always
    /// fits the `u16` timestamps on `CandidateSubmissionV2`.
    pub duration_seconds: i64,

    pub questions_content_hash: [u8; 32],

    #[max_len(MAX_URI_LEN)]
    pub questions_uri: String,

    pub content_key_commitment: [u8; 32],
    pub questions_decryption_key: [u8; 32],
    pub content_key_revealed: bool,
    pub answer_key_commitment: [u8; 32],

    /// Flat, one byte per question -- v1 stored a `Vec<QuestionAnswerKey>`
    /// that reserved two variant slots and three length prefixes per
    /// question to hold a single byte. Only mcq and trueFalse exist, and
    /// both are exactly one byte.
    ///
    /// This is also the commitment format: `reveal_answer_key_v2` hashes
    /// these bytes with the salt and checks the result against
    /// `answer_key_commitment`, so the client's commitment builder has to
    /// change in lockstep or a session becomes permanently unscorable.
    #[max_len(MAX_QUESTIONS)]
    pub revealed_answer_key: Vec<u8>,

    pub key_revealed: bool,
    pub salt: [u8; 32],
    pub status: TestStatus,

    /// How long after `results_published_at` the per-candidate accounts
    /// stay readable before anyone may close them.
    pub dispute_window_seconds: u32,

    /// Registered candidates with a submission account. `publish_results`
    /// refuses unless the accumulator has scored exactly this many, so an
    /// authority cannot publish a root that leaves a student out.
    pub submissions_count: u16,

    pub results_count: u16,
    pub results_root: [u8; 32],

    /// Zero until `publish_results`. Also the clock the dispute window
    /// counts from.
    pub results_published_at: i64,

    pub bump: u8,
}

/// Lower bound on the dispute window, enforced on-chain so an authority
/// cannot publish results and immediately close every account a student
/// would need to contest them.
pub const MIN_DISPUTE_WINDOW_SECONDS: u32 = 24 * 60 * 60;
/// Upper bound, so nobody locks the sponsor's rent up indefinitely.
pub const MAX_DISPUTE_WINDOW_SECONDS: u32 = 180 * 24 * 60 * 60;

/// Exam length ceiling, set by `CandidateSubmissionV2`'s `u16` timestamps
/// (18 hours 12 minutes). v1 used `u32` per question for a value that has
/// never needed more than two bytes.
pub const MAX_DURATION_SECONDS: i64 = u16::MAX as i64;

impl TestSessionV2 {
    pub fn space_for(num_signers: usize, question_count: u8, name_len: usize, uri_len: usize) -> usize {
        8 // discriminator
            + 1 // layout_version
            + 32 // authority
            + 32 // rent_payer
            + (4 + name_len)
            + (4 + num_signers * 32) // signers
            + 1 // threshold
            + 1 // approval_bitmap
            + 1 // reveal_threshold
            + 1 // reveal_approval_bitmap
            + 8 // start_time
            + 1 // is_unlocked
            + 1 // question_count
            + 8 // duration_seconds
            + 32 // questions_content_hash
            + (4 + uri_len)
            + 32 // content_key_commitment
            + 32 // questions_decryption_key
            + 1 // content_key_revealed
            + 32 // answer_key_commitment
            + (4 + question_count as usize) // revealed_answer_key
            + 1 // key_revealed
            + 32 // salt
            + 1 // status
            + 4 // dispute_window_seconds
            + 2 // submissions_count
            + 2 // results_count
            + 32 // results_root
            + 8 // results_published_at
            + 1 // bump
    }
}

/// One candidate's answers. Temporary: closed once results are published
/// and the dispute window has passed, with the rent returning to whoever
/// `rent_payer_kind` names.
///
/// Created by `register_student_v2` rather than on first answer, so the
/// student's wallet never pays rent and can be funded for fees alone --
/// which is what removes the silent-drop failure mode, since an
/// underfunded payer's transaction is accepted and then never processed.
#[account]
#[derive(InitSpace)]
pub struct CandidateSubmissionV2 {
    pub layout_version: u8,
    pub candidate: Pubkey,
    pub test_session: Pubkey,

    /// Needed to build this candidate's results leaf and to find their
    /// registration without a second lookup.
    pub roll_number: u32,

    /// Covers the paired `StudentRegistration` too: `register_student_v2`
    /// creates both with the same payer and `close_candidate` closes both.
    pub rent_payer_kind: RentPayerKind,

    /// One byte per question. `UNANSWERED` (0xFF) means no answer -- free,
    /// because mcq and trueFalse answers are an option index or a 0/1 flag
    /// and can never reach 255. The answer key rejects 0xFF so the
    /// sentinel can never be scored as correct.
    #[max_len(MAX_QUESTIONS)]
    pub answers: Vec<u8>,

    /// Seconds since `start_time`, per question. Nothing on-chain reads
    /// these; the client does (time taken, and the newer-wins merge
    /// against its offline cache), which is why they shrank to `u16`
    /// rather than going away.
    #[max_len(MAX_QUESTIONS)]
    pub timestamps: Vec<u16>,

    pub locked: bool,
    /// Correct answers. `u8` because `question_count` is a `u8`.
    pub score: u8,
    pub scored: bool,
    pub bump: u8,
}

/// The "no answer recorded" sentinel in `CandidateSubmissionV2.answers`.
pub const UNANSWERED: u8 = 0xFF;

impl CandidateSubmissionV2 {
    pub fn space_for(question_count: u8) -> usize {
        let q = question_count as usize;
        8 // discriminator
            + 1 // layout_version
            + 32 // candidate
            + 32 // test_session
            + 4 // roll_number
            + 1 // rent_payer_kind
            + (4 + q) // answers
            + (4 + 2 * q) // timestamps
            + 1 // locked
            + 1 // score
            + 1 // scored
            + 1 // bump
    }
}

/// Holds the growing Merkle frontier while results are being scored, and
/// is closed when they are published.
///
/// A separate account rather than fields on the session because the
/// frontier is 512 bytes of scaffolding: useful for the minutes between
/// the first score and `publish_results`, worthless afterwards. Keeping
/// it off the one account that is never closable means those bytes are
/// refunded instead of paid for forever.
#[account]
#[derive(InitSpace)]
pub struct ResultsAccumulator {
    pub layout_version: u8,
    pub test_session: Pubkey,
    /// Leaves appended so far. `publish_results` requires this to equal
    /// the session's `submissions_count`.
    pub count: u16,
    /// One node per level; see `merkle::append`.
    pub frontier: [[u8; 32]; crate::merkle::TREE_DEPTH],
    pub bump: u8,
}

impl ResultsAccumulator {
    pub const fn space() -> usize {
        8 // discriminator
            + 1 // layout_version
            + 32 // test_session
            + 2 // count
            + 32 * crate::merkle::TREE_DEPTH // frontier
            + 1 // bump
    }
}
