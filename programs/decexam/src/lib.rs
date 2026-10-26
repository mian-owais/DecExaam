use anchor_lang::prelude::*;

pub mod errors;
pub mod merkle;
pub mod events;
pub mod instructions;
pub mod state;

use instructions::*;

declare_id!("6AcZSp7eKWx7hB8QwTpM1MpzCutxq3qwFvkV8JKex6f8");

#[program]
pub mod decexam {
    use super::*;

    /// Creates a session: `payer` is separate from `authority` and is
    /// recorded, so every later close refunds whoever actually paid.
    ///
    /// Takes two independent thresholds. `threshold` gates the unlock;
    /// `reveal_threshold` gates publishing the answer key, which is the
    /// more sensitive of the two. Both are bounded to the signer count,
    /// and the signer set must contain no duplicates -- a repeated pubkey
    /// can only ever set one approval bit, which would make a threshold
    /// unreachable rather than merely weaker.
    #[allow(clippy::too_many_arguments)]
    pub fn initialize_test_session(
        ctx: Context<InitializeTestSession>,
        test_id: u64,
        name: String,
        signers: Vec<Pubkey>,
        threshold: u8,
        reveal_threshold: u8,
        start_time: i64,
        question_count: u8,
        duration_seconds: i64,
        dispute_window_seconds: u32,
        questions_content_hash: [u8; 32],
        questions_uri: String,
        content_key_commitment: [u8; 32],
        answer_key_commitment: [u8; 32],
    ) -> Result<()> {
        instructions::initialize_test_session::handler(
            ctx,
            test_id,
            name,
            signers,
            threshold,
            reveal_threshold,
            start_time,
            question_count,
            duration_seconds,
            dispute_window_seconds,
            questions_content_hash,
            questions_uri,
            content_key_commitment,
            answer_key_commitment,
        )
    }

    /// A listed signer approves unlocking, recorded as a bit rather than
    /// a pubkey pushed onto a vector.
    pub fn approve_unlock(ctx: Context<ApproveUnlock>) -> Result<()> {
        instructions::approve_unlock::handler(ctx)
    }

    /// A listed signer approves revealing the answer key, once the exam
    /// has ended. Independent of `approve_unlock`: this is the most
    /// sensitive action in the program, so it has its own threshold and
    /// its own bitmap, and `reveal_answer_key` enforces it on every
    /// chunk.
    pub fn approve_reveal(ctx: Context<ApproveReveal>) -> Result<()> {
        instructions::approve_reveal::handler(ctx)
    }

    /// Permissionless: opens the exam window once the threshold is met
    /// and `start_time` has passed.
    pub fn unlock_session(ctx: Context<UnlockSession>) -> Result<()> {
        instructions::unlock_session::handler(ctx)
    }

    /// Discards an unused session, refunding `rent_payer`. Refused once
    /// the exam has begun -- the session is the permanent record.
    pub fn close_session(ctx: Context<CloseSession>) -> Result<()> {
        instructions::close_session::handler(ctx)
    }

    /// Registers a student and creates their submission up front, so the
    /// student's wallet never has to hold rent.
    pub fn register_student(
        ctx: Context<RegisterStudent>,
        roll_number: u32,
        name: String,
        fund_lamports: u64,
    ) -> Result<()> {
        instructions::register_student::handler(ctx, roll_number, name, fund_lamports)
    }

    /// Removes a registration before the exam opens, refunding both
    /// accounts to `rent_payer`.
    pub fn remove_student(ctx: Context<RemoveStudent>, roll_number: u32) -> Result<()> {
        instructions::remove_student::handler(ctx, roll_number)
    }

    /// Permissionless: closes the exam window once its time is up.
    pub fn end_test(ctx: Context<EndTest>) -> Result<()> {
        instructions::end_test::handler(ctx)
    }

    /// Candidate writes or clears answers. One byte per answer; 0xFF
    /// clears.
    pub fn submit_answers(
        ctx: Context<SubmitAnswers>,
        entries: Vec<AnswerEntry>,
    ) -> Result<()> {
        instructions::submit_answers::handler(ctx, entries)
    }

    /// Candidate ends their own attempt early.
    pub fn submit_test(ctx: Context<SubmitTest>) -> Result<()> {
        instructions::submit_test::handler(ctx)
    }

    /// Authority publishes the question-paper decryption key, checked
    /// against the commitment made at creation.
    pub fn reveal_content_key(
        ctx: Context<RevealContentKey>,
        content_key: [u8; 32],
    ) -> Result<()> {
        instructions::reveal_content_key::handler(ctx, content_key)
    }

    /// Authority reveals the flat answer key in chunks, verified against
    /// the commitment once complete.
    ///
    /// Requires `reveal_threshold` approvals via `approve_reveal`,
    /// re-checked on every chunk.
    pub fn reveal_answer_key(
        ctx: Context<RevealAnswerKey>,
        start_index: u8,
        chunk: Vec<u8>,
        salt: [u8; 32],
    ) -> Result<()> {
        instructions::reveal_answer_key::handler(ctx, start_index, chunk, salt)
    }

    /// Permissionless: scores one candidate once the key is revealed.
    pub fn score_submission(ctx: Context<ScoreSubmission>) -> Result<()> {
        instructions::score_submission::handler(ctx)
    }

    /// Opens the results tree. Must land before any scoring.
    pub fn open_results(ctx: Context<OpenResults>) -> Result<()> {
        instructions::open_results::handler(ctx)
    }

    /// Permissionless: writes the results root onto the session once
    /// every registered candidate has been scored, and closes the
    /// accumulator.
    pub fn publish_results(ctx: Context<PublishResults>) -> Result<()> {
        instructions::publish_results::handler(ctx)
    }

    /// Permissionless: reclaims one candidate's registration and
    /// submission after the dispute window, refunding whoever paid.
    pub fn close_candidate(ctx: Context<CloseCandidate>, roll_number: u32) -> Result<()> {
        instructions::close_candidate::handler(ctx, roll_number)
    }

    /// Authority lengthens the dispute window. Increase only.
    pub fn extend_dispute_window(
        ctx: Context<ExtendDisputeWindow>,
        new_window_seconds: u32,
    ) -> Result<()> {
        instructions::extend_dispute_window::handler(ctx, new_window_seconds)
    }
}
