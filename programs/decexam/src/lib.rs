use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;
pub mod vault;

use instructions::*;
use state::QuestionAnswerKey;

// v2. The previous deployment (DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc)
// is left alone rather than upgraded in place: `StudentRegistration` gained
// a `candidate` field, so every registration account written by v1 is both
// undersized and laid out differently. Upgrading the old address would have
// left those accounts un-deserializable while their parent sessions still
// read fine -- a half-broken roster is worse than a clean break. Under a new
// id the old accounts simply are not ours, and the client finds nothing
// instead of finding something it cannot parse.
declare_id!("HEWNPVrsErt39a1tumoF5uqC7NZ8qPiKWtnP2gkfT6q2");

#[program]
pub mod decexam {
    use super::*;

    /// Create a new TestSession. Commits the question-paper content hash
    /// and the answer-key commitment on-chain before any candidate can
    /// access anything, and configures the multi-sig signer set, approval
    /// threshold, scheduled start time, and the shared exam duration.
    pub fn initialize_test_session(
        ctx: Context<InitializeTestSession>,
        test_id: u64,
        name: String,
        signers: Vec<Pubkey>,
        threshold: u8,
        start_time: i64,
        question_count: u8,
        duration_seconds: i64,
        questions_content_hash: [u8; 32],
        questions_uri: String,
        content_key_commitment: [u8; 32],
        answer_key_commitment: [u8; 32],
        answer_byte_cap: u8,
    ) -> Result<()> {
        instructions::initialize_test_session::handler(
            ctx,
            test_id,
            name,
            signers,
            threshold,
            start_time,
            question_count,
            duration_seconds,
            questions_content_hash,
            questions_uri,
            content_key_commitment,
            answer_key_commitment,
            answer_byte_cap,
        )
    }

    /// One of the authorized multi-sig signers approves the unlock.
    pub fn approve_unlock(ctx: Context<ApproveUnlock>) -> Result<()> {
        instructions::approve_unlock::handler(ctx)
    }

    /// Permissionless: flips the session open once threshold approvals
    /// AND the scheduled start time are both satisfied. Opens the shared
    /// exam window (`start_time..start_time+duration_seconds`).
    pub fn unlock_session(ctx: Context<UnlockSession>) -> Result<()> {
        instructions::unlock_session::handler(ctx)
    }

    /// Authority closes a TestSession it no longer wants (a mistaken or
    /// test creation, an abandoned draft), refunding its rent. Cleanup
    /// only -- doesn't cascade to any registrations/submissions/certificates
    /// that reference it.
    pub fn close_session(ctx: Context<CloseSession>) -> Result<()> {
        instructions::close_session::handler(ctx)
    }

    /// Authority allots a unique roll number to a student ahead of the
    /// exam. The roll number's PDA seeding means a duplicate simply fails
    /// to register -- no separate uniqueness check needed. Same trick for
    /// `cnic_hash`: a sha256 of the student's government ID, hashed
    /// client-side so the raw ID never touches the chain.
    pub fn register_student(
        ctx: Context<RegisterStudent>,
        roll_number: u32,
        name: String,
        cnic_hash: [u8; 32],
        fund_lamports: u64,
    ) -> Result<()> {
        instructions::register_student::handler(ctx, roll_number, name, cnic_hash, fund_lamports)
    }

    /// Permissionless: a candidate registers themselves for an existing
    /// session, no wallet or authority approval needed -- signed by their
    /// own roll-number-derived keypair (see `studentIdentity.ts`). Same
    /// on-chain uniqueness guarantees as `register_student`.
    pub fn self_register_student(
        ctx: Context<SelfRegisterStudent>,
        roll_number: u32,
        name: String,
        cnic_hash: [u8; 32],
    ) -> Result<()> {
        instructions::self_register_student::handler(ctx, roll_number, name, cnic_hash)
    }

    /// Authority removes a student's registration, freeing their roll
    /// number and CNIC hash to register again.
    pub fn remove_student(ctx: Context<RemoveStudent>, _roll_number: u32) -> Result<()> {
        instructions::remove_student::handler(ctx)
    }

    /// Permissionless: flips the session to `Ended` once the shared exam
    /// window has closed. Every question has been available since unlock,
    /// so there is nothing left to release -- this is purely a time gate.
    pub fn end_test(ctx: Context<EndTest>) -> Result<()> {
        instructions::end_test::handler(ctx)
    }

    /// Permissionless: records that the reveal window closed with the
    /// answer key still unrevealed. Takes no signer precisely so that the
    /// authority whose silence it documents cannot suppress it. Not
    /// terminal -- a late reveal is still accepted.
    pub fn mark_reveal_missed(ctx: Context<MarkRevealMissed>) -> Result<()> {
        instructions::mark_reveal_missed::handler(ctx)
    }

    /// Authority tops up this session's shared vault, which
    /// `submit_answer`/`submit_test` draw on to reimburse candidates'
    /// submission-account rent -- see vault.rs.
    pub fn fund_vault(ctx: Context<FundVault>, amount: u64) -> Result<()> {
        instructions::fund_vault::handler(ctx, amount)
    }

    /// Authority reclaims whatever is left in the vault -- surplus funding
    /// and every no-show's unclaimed share, in one call.
    pub fn withdraw_vault_surplus(ctx: Context<WithdrawVaultSurplus>) -> Result<()> {
        instructions::withdraw_vault_surplus::handler(ctx)
    }

    /// Candidate submits (or changes) their answer for any question, in
    /// any order, until the exam window closes or their submission locks.
    pub fn submit_answer(
        ctx: Context<SubmitAnswer>,
        question_index: u8,
        answer: Vec<u8>,
    ) -> Result<()> {
        instructions::submit_answer::handler(ctx, question_index, answer)
    }

    /// Candidate explicitly finalizes their submission early. Immediate
    /// and irreversible.
    pub fn submit_test(ctx: Context<SubmitTest>) -> Result<()> {
        instructions::submit_test::handler(ctx)
    }

    /// Authority reveals the AES-256-GCM key needed to decrypt the question
    /// paper, once the session is unlocked; verified on-chain against the
    /// commitment made at test creation.
    pub fn reveal_content_key(ctx: Context<RevealContentKey>, content_key: [u8; 32]) -> Result<()> {
        instructions::reveal_content_key::handler(ctx, content_key)
    }

    /// One of the authorized multi-sig signers approves revealing the
    /// answer key, once the exam has ended. Independent from
    /// `approve_unlock`'s approvals -- this is the single most sensitive
    /// action in the program, so it gets its own threshold gate.
    pub fn approve_reveal(ctx: Context<ApproveReveal>) -> Result<()> {
        instructions::approve_reveal::handler(ctx)
    }

    /// Authority reveals the accepted-answer table (one or more chunks);
    /// requires threshold `approve_reveal` approvals first, then is
    /// verified on-chain against the commitment made at test creation.
    pub fn reveal_answer_key(
        ctx: Context<RevealAnswerKey>,
        start_index: u8,
        chunk: Vec<QuestionAnswerKey>,
        salt: [u8; 32],
    ) -> Result<()> {
        instructions::reveal_answer_key::handler(ctx, start_index, chunk, salt)
    }

    /// Permissionless: scores a candidate's submission once the answer
    /// key has been fully revealed.
    pub fn score_submission(ctx: Context<ScoreSubmission>) -> Result<()> {
        instructions::score_submission::handler(ctx)
    }

    /// Authority issues a completion certificate for a scored candidate.
    /// A lightweight on-chain record (score, question count, timestamp) --
    /// not an SPL token/NFT -- seeded so double-issuance is impossible.
    pub fn issue_certificate(ctx: Context<IssueCertificate>) -> Result<()> {
        instructions::issue_certificate::handler(ctx)
    }
}
