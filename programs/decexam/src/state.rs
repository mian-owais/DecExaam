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

/// How long after the exam window closes the authority has to reveal the
/// answer key before anyone may record the miss on-chain.
///
/// Deliberately a program constant rather than a per-session field the
/// authority chooses: the authority is precisely the party this deadline
/// exists to constrain, so letting them set it would let them set it to a
/// century. A fixed window is both a stronger guarantee and one less
/// mutable byte in `TestSession`.
pub const REVEAL_WINDOW_SECONDS: i64 = 72 * 60 * 60;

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
    ///
    /// Note what this does and does not buy: requiring approvals stops a
    /// lone authority from revealing unilaterally, but it cannot compel
    /// anyone to reveal at all -- withholding a secret is not something a
    /// chain can prevent. `REVEAL_WINDOW_SECONDS` and `mark_reveal_missed`
    /// cover that half, by making the silence permanent and public rather
    /// than preventing it. On a single-signer session (`threshold == 1`)
    /// this gate is consistency, not security.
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
    /// The instant after which `mark_reveal_missed` will accept a call, if
    /// the answer key still has not been revealed. Derived, not stored --
    /// see `REVEAL_WINDOW_SECONDS` for why it is not the authority's to set.
    pub fn reveal_deadline(&self) -> i64 {
        self.start_time + self.duration_seconds + REVEAL_WINDOW_SECONDS
    }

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
    /// The reveal deadline passed with the answer key still unrevealed --
    /// recorded by `mark_reveal_missed`, which anyone may call. Appended
    /// last deliberately: Borsh serializes these by index, so inserting
    /// mid-enum would silently reinterpret every stored status.
    ///
    /// Not a terminal state. A late reveal is still accepted (see
    /// `reveal_answer_key`), because the durable artifact is the emitted
    /// `RevealMissed` event, not this mutable field -- and refusing the
    /// late key would punish every candidate for one authority's delay.
    RevealMissed,
}

/// One per (test_session, roll_number), PDA-seeded on the roll number so
/// `init` itself enforces "unique roll number" -- a second registration at
/// the same number simply fails, no extra bookkeeping needed.
///
/// This binds a roll number to a specific `candidate` pubkey, and
/// `submit_answer`/`submit_test` will not accept a signature from anyone
/// else. Earlier versions derived the candidate's keypair from
/// `sha256(test_session || roll_number)` and stored no pubkey at all, which
/// made the roll number itself the entire credential -- anyone who guessed
/// a registered number could reconstruct that student's keypair and sit
/// their exam. The roll number is now a lookup handle, not a secret.
#[account]
#[derive(InitSpace)]
pub struct StudentRegistration {
    pub test_session: Pubkey,

    /// The one key permitted to answer as this student. Supplied at
    /// registration and never mutated afterwards: there is deliberately no
    /// instruction that rewrites it, because a setter on this field would
    /// hand whoever could call it the ability to take over a candidate --
    /// the precise attack the field exists to close. Rebinding means
    /// `remove_student` + register again, which is authority-gated and
    /// leaves an audit trail.
    pub candidate: Pubkey,

    pub roll_number: u32,

    #[max_len(MAX_STUDENT_NAME_LEN)]
    pub name: String,

    /// sha256 of a normalized government ID (CNIC or equivalent), hashed
    /// client-side -- the raw ID never touches the chain, only this fixed-
    /// size commitment. Paired with `CnicMarker`'s `init` constraint below
    /// to reject a second registration under the same ID within this
    /// session, without exposing the ID itself on a public, permanent
    /// ledger. The plaintext is kept only in the registering browser's
    /// local storage, for the teacher's own physical ID check at exam time.
    pub cnic_hash: [u8; 32],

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
    /// (177 bytes).
    pub fn space_for(name_len: usize) -> usize {
        8 // discriminator
            + 32 // test_session
            + 32 // candidate
            + 4 // roll_number
            + (4 + name_len) // name
            + 32 // cnic_hash
            + 1 // bump
    }
}

/// A marker account whose only purpose is to make "this CNIC hash is
/// already registered for this session" a PDA-uniqueness violation, the
/// same trick `StudentRegistration` itself uses for roll numbers. Seeded on
/// `(test_session, cnic_hash)`, so `init` alone rejects a duplicate ID --
/// no extra bookkeeping or lookup needed. The same ID *can* register again
/// in a *different* session (a student sitting multiple exams), since the
/// seed includes `test_session`.
#[account]
#[derive(InitSpace)]
pub struct CnicMarker {
    pub test_session: Pubkey,

    /// The roll number this ID was registered under, so the marker is
    /// independently useful as a hash -> roll-number lookup, not just an
    /// existence check.
    pub roll_number: u32,

    /// PDA bump.
    pub bump: u8,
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
