use anchor_lang::prelude::*;

/// Maximum number of multi-sig signers a TestSession can have
/// (e.g. exam board + independent auditor + host institution, with headroom).
pub const MAX_SIGNERS: usize = 5;

/// Maximum number of questions supported per TestSession.
/// Increase if you need larger exams, but note this directly increases the
/// on-chain account size (and therefore rent cost) for every session --
/// and, more importantly, `revealed_answer_key`'s worst-case size
/// (`MAX_QUESTIONS * MAX_ACCEPTED_PER_QUESTION * MAX_ANSWER_BYTES`, plus
/// small per-entry overhead) must stay under Solana's 10,240-byte limit on
/// how much an account can grow within a single transaction, since `init`
/// reserves the full declared space up front.
pub const MAX_QUESTIONS: usize = 50;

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

/// Max bytes for the plaintext registration secret a candidate submits to
/// `self_register_student`. Never stored on-chain (only its hash is), so
/// this just bounds transaction size -- a real classroom passphrase is
/// nowhere near this long.
pub const MAX_SECRET_LEN: usize = 128;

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

    /// PDA bump.
    pub bump: u8,

    /// sha256 of a passphrase the authority sets at creation and shares with
    /// their own class out-of-band (email, classroom announcement, printed
    /// slip). `self_register_student` hashes the candidate-supplied
    /// passphrase and checks it against this commitment before allowing the
    /// registration, so a stranger who merely finds/guesses the session's
    /// public address can't self-register -- only someone who was actually
    /// given the passphrase can. Known limitation: like any on-chain secret,
    /// the plaintext becomes publicly readable the moment the first
    /// registration transaction lands, since Solana transactions are public;
    /// this stops opportunistic/bot registration, it isn't long-term
    /// secrecy. Zeroed (all-zero hash) means no secret is required.
    pub registration_secret_hash: [u8; 32],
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

    /// On-chain timestamp of the most recent submission for each question,
    /// used to cross-reference against camera/invigilation footage if a
    /// timing anomaly is flagged.
    #[max_len(MAX_QUESTIONS)]
    pub timestamps: Vec<i64>,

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
