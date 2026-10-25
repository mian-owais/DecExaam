use anchor_lang::prelude::*;

pub mod errors;
pub mod merkle;
pub mod events;
pub mod instructions;
pub mod state;

use instructions::*;
use state::QuestionAnswerKey;

declare_id!("DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc");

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
    /// to register -- no separate uniqueness check needed. A student is
    /// identified by `(test_session, roll_number)` and nothing else.
    pub fn register_student(
        ctx: Context<RegisterStudent>,
        roll_number: u32,
        name: String,
        fund_lamports: u64,
    ) -> Result<()> {
        instructions::register_student::handler(ctx, roll_number, name, fund_lamports)
    }

    // `self_register_student` was removed here. It was `payer = candidate`
    // while `remove_student` is `close = authority`, so a student who
    // registered themselves paid their own rent and the creator collected
    // it back -- rent has to return to whoever actually paid it. Nothing in
    // the app ever called it (it existed only in the IDL), and it also
    // allocated a fixed `8 + INIT_SPACE` instead of `space_for(name.len())`,
    // overpaying on every short name. With it gone, every closable v1
    // account is authority-paid and `close = authority` is correct by
    // construction, with no layout change and no migration. Self-service
    // registration returns in v2, where the account records its own payer.

    /// Authority removes a student's registration, freeing their roll
    /// number to register again.
    pub fn remove_student(ctx: Context<RemoveStudent>, _roll_number: u32) -> Result<()> {
        instructions::remove_student::handler(ctx)
    }

    /// Permissionless: flips the session to `Ended` once the shared exam
    /// window has closed. Every question has been available since unlock,
    /// so there is nothing left to release -- this is purely a time gate.
    pub fn end_test(ctx: Context<EndTest>) -> Result<()> {
        instructions::end_test::handler(ctx)
    }

    /// Candidate submits (or changes) answers for any questions, in any
    /// order, until the exam window closes or their submission locks.
    /// Batched: a whole paper is one call at the answer-byte-cap this app
    /// produces, rather than one call per question.
    pub fn submit_answers(ctx: Context<SubmitAnswers>, entries: Vec<AnswerEntry>) -> Result<()> {
        instructions::submit_answers::handler(ctx, entries)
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

    /// Records a signer's approval to reveal the v1 answer key.
    ///
    /// **Historical, and it gates nothing.** This used to be documented
    /// here as "its own threshold gate", which was never true: nothing
    /// reads `reveal_approvals`, and `reveal_answer_key` below checks only
    /// `has_one = authority`. The claim mattered because these doc
    /// comments are compiled into the IDL the browser loads, so the one
    /// place an integrator would look asserted a control that did not
    /// exist. Kept callable rather than removed, since deleting it is a
    /// breaking IDL change for no behavioural gain, and v1 layouts cannot
    /// change while v1 sessions are live.
    ///
    /// v2 has the real gate: see `approve_reveal_v2`.
    pub fn approve_reveal(ctx: Context<ApproveReveal>) -> Result<()> {
        instructions::approve_reveal::handler(ctx)
    }

    /// Authority reveals the accepted-answer table (one or more chunks),
    /// verified on-chain against the commitment made at test creation.
    ///
    /// Single-authority: multi-sig gates only `unlock_session` in v1. The
    /// commitment check proves the key was fixed before the exam opened
    /// and not altered afterwards, but says nothing about *when* it was
    /// published or by how many parties. `reveal_answer_key_v2` is the
    /// version with a threshold.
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

    /* ------------------------------------------------------------------ */
    /* v2                                                                  */
    /*                                                                     */
    /* Separate entry points, not replacements. v1 sessions are live on    */
    /* devnet and must keep working against this same binary -- and an     */
    /* account's discriminator comes from its struct name, so the two      */
    /* layouts cannot share one set of handlers however similar they look. */
    /* ------------------------------------------------------------------ */

    /// Creates a v2 session: `payer` is separate from `authority` and is
    /// recorded, so every later close refunds whoever actually paid.
    ///
    /// Takes two independent thresholds. `threshold` gates the unlock;
    /// `reveal_threshold` gates publishing the answer key, which is the
    /// more sensitive of the two. Both are bounded to the signer count,
    /// and the signer set must contain no duplicates -- a repeated pubkey
    /// can only ever set one approval bit, which would make a threshold
    /// unreachable rather than merely weaker.
    #[allow(clippy::too_many_arguments)]
    pub fn initialize_test_session_v2(
        ctx: Context<InitializeTestSessionV2>,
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
        instructions::initialize_test_session_v2::handler(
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
    pub fn approve_unlock_v2(ctx: Context<ApproveUnlockV2>) -> Result<()> {
        instructions::approve_unlock_v2::handler(ctx)
    }

    /// A listed signer approves revealing the answer key, once the exam
    /// has ended. Independent of `approve_unlock_v2`: this is the most
    /// sensitive action in the program, so it has its own threshold and
    /// its own bitmap, and `reveal_answer_key_v2` enforces it on every
    /// chunk.
    pub fn approve_reveal_v2(ctx: Context<ApproveRevealV2>) -> Result<()> {
        instructions::approve_reveal_v2::handler(ctx)
    }

    /// Permissionless: opens the exam window once the threshold is met
    /// and `start_time` has passed.
    pub fn unlock_session_v2(ctx: Context<UnlockSessionV2>) -> Result<()> {
        instructions::unlock_session_v2::handler(ctx)
    }

    /// Discards an unused session, refunding `rent_payer`. Refused once
    /// the exam has begun -- the session is the permanent record.
    pub fn close_session_v2(ctx: Context<CloseSessionV2>) -> Result<()> {
        instructions::close_session_v2::handler(ctx)
    }

    /// Registers a student and creates their submission up front, so the
    /// student's wallet never has to hold rent.
    pub fn register_student_v2(
        ctx: Context<RegisterStudentV2>,
        roll_number: u32,
        name: String,
        fund_lamports: u64,
    ) -> Result<()> {
        instructions::register_student_v2::handler(ctx, roll_number, name, fund_lamports)
    }

    /// Removes a registration before the exam opens, refunding both
    /// accounts to `rent_payer`.
    pub fn remove_student_v2(ctx: Context<RemoveStudentV2>, roll_number: u32) -> Result<()> {
        instructions::remove_student_v2::handler(ctx, roll_number)
    }

    /// Permissionless: closes the exam window once its time is up.
    pub fn end_test_v2(ctx: Context<EndTestV2>) -> Result<()> {
        instructions::end_test_v2::handler(ctx)
    }

    /// Candidate writes or clears answers. One byte per answer; 0xFF
    /// clears.
    pub fn submit_answers_v2(
        ctx: Context<SubmitAnswersV2>,
        entries: Vec<AnswerEntryV2>,
    ) -> Result<()> {
        instructions::submit_answers_v2::handler(ctx, entries)
    }

    /// Candidate ends their own attempt early.
    pub fn submit_test_v2(ctx: Context<SubmitTestV2>) -> Result<()> {
        instructions::submit_test_v2::handler(ctx)
    }

    /// Authority publishes the question-paper decryption key, checked
    /// against the commitment made at creation.
    pub fn reveal_content_key_v2(
        ctx: Context<RevealContentKeyV2>,
        content_key: [u8; 32],
    ) -> Result<()> {
        instructions::reveal_content_key_v2::handler(ctx, content_key)
    }

    /// Authority reveals the flat answer key in chunks, verified against
    /// the commitment once complete.
    ///
    /// Requires `reveal_threshold` approvals via `approve_reveal_v2`,
    /// re-checked on every chunk. Unlike v1's docstring, this one is
    /// enforced.
    pub fn reveal_answer_key_v2(
        ctx: Context<RevealAnswerKeyV2>,
        start_index: u8,
        chunk: Vec<u8>,
        salt: [u8; 32],
    ) -> Result<()> {
        instructions::reveal_answer_key_v2::handler(ctx, start_index, chunk, salt)
    }

    /// Permissionless: scores one candidate once the key is revealed.
    pub fn score_submission_v2(ctx: Context<ScoreSubmissionV2>) -> Result<()> {
        instructions::score_submission_v2::handler(ctx)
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
