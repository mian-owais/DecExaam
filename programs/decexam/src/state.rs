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
/// this formula, in `tests/account_sizes.rs`, since sizing math alone
/// already proved unreliable here once. The worst case is under 10,240
/// bytes with a wide margin at `MAX_QUESTIONS = 120`.
pub const MAX_QUESTIONS: usize = 120;

/// A max-length URI pointing at off-chain (IPFS/Arweave/...) content.
pub const MAX_URI_LEN: usize = 200;

/// Max bytes for a registered student's display name.
pub const MAX_STUDENT_NAME_LEN: usize = 64;

/// Max bytes for a session's human-readable display name.
pub const MAX_SESSION_NAME_LEN: usize = 80;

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
/// store the student's pubkey: that lives on the student's
/// `CandidateSubmission`, which records both `candidate` and `roll_number`.
/// The candidate's signing keypair is derived client-side from a secret
/// per-student exam code, so the roll number alone is not a credential.
/// This account is the authority-controlled allow-list ("is this roll
/// number registered for this test") and holds the display name.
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


/* ---------------------------------------------------------------------- */
/* Layouts                                                                 */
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
    /// `TestSession.rent_payer` paid -- today, DecExam's relayer.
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
pub struct TestSession {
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

    /// How many listed signers must `approve_reveal` before the answer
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
    /// fits the `u16` timestamps on `CandidateSubmission`.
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
    /// This is also the commitment format: `reveal_answer_key` hashes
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

/// Exam length ceiling, set by `CandidateSubmission`'s `u16` timestamps
/// (18 hours 12 minutes). v1 used `u32` per question for a value that has
/// never needed more than two bytes.
pub const MAX_DURATION_SECONDS: i64 = u16::MAX as i64;

impl TestSession {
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
/// Created by `register_student` rather than on first answer, so the
/// student's wallet never pays rent and can be funded for fees alone --
/// which is what removes the silent-drop failure mode, since an
/// underfunded payer's transaction is accepted and then never processed.
#[account]
#[derive(InitSpace)]
pub struct CandidateSubmission {
    pub layout_version: u8,
    pub candidate: Pubkey,
    pub test_session: Pubkey,

    /// Needed to build this candidate's results leaf and to find their
    /// registration without a second lookup.
    pub roll_number: u32,

    /// Covers the paired `StudentRegistration` too: `register_student`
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

/// The "no answer recorded" sentinel in `CandidateSubmission.answers`.
pub const UNANSWERED: u8 = 0xFF;

impl CandidateSubmission {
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
