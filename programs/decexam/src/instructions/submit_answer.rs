use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;
use crate::vault::{load_or_init_submission, write_submission, VAULT_SEED};

/// Candidate submits (or changes) their answer for any question, in any
/// order -- there is no "current question" anymore; every question is
/// available for the whole exam window. The submission account is created
/// lazily on first answer (PDA per candidate per test session), funded by
/// the session vault rather than the candidate -- see vault.rs's
/// `load_or_init_submission` for why that needs a hand-written CPI and
/// can't use Anchor's `init`/`init_if_needed` sugar. Answers are upserted
/// by index and timestamped by the on-chain clock for later audit against
/// camera/invigilation footage.
pub fn handler(ctx: Context<SubmitAnswer>, question_index: u8, answer: Vec<u8>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );
    require!(
        question_index < test_session.question_count,
        DecExamError::WrongQuestionIndex
    );
    require!(
        answer.len() <= test_session.answer_byte_cap as usize,
        DecExamError::AnswerTooLong
    );

    let now = Clock::get()?.unix_timestamp;
    let window_end = test_session.start_time + test_session.duration_seconds;
    require!(now <= window_end, DecExamError::ExamWindowClosed);
    // Stored relative to start_time so it fits in u32 -- see the
    // `timestamps` field doc comment on CandidateSubmission.
    let elapsed = (now - test_session.start_time).max(0) as u32;

    let mut submission = load_or_init_submission(
        &ctx.accounts.submission.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        ctx.program_id,
        &test_session.key(),
        &ctx.accounts.candidate.key(),
        ctx.bumps.vault,
        ctx.bumps.submission,
        test_session.question_count,
        test_session.answer_byte_cap,
    )?;
    require!(!submission.locked, DecExamError::SubmissionLocked);

    let idx = question_index as usize;
    submission.answers[idx] = answer;
    submission.timestamps[idx] = elapsed;

    write_submission(&ctx.accounts.submission.to_account_info(), &submission)
}

#[derive(Accounts)]
#[instruction(question_index: u8, answer: Vec<u8>)]
pub struct SubmitAnswer<'info> {
    #[account(mut)]
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSession>,

    /// Proves this signer is the candidate registered for this session.
    ///
    /// No `seeds` constraint and no `roll_number` argument on purpose:
    /// `Account<StudentRegistration>` already establishes that this
    /// account is owned by this program and carries the right
    /// discriminator, so it can only have been created by
    /// `register_student`/`self_register_student`. The two `has_one`s then
    /// pin it to exactly this (session, signer) pair. Re-deriving the PDA
    /// would prove nothing further and would force a roll number into
    /// every answer transaction.
    #[account(
        has_one = test_session @ DecExamError::RegistrationSessionMismatch,
        has_one = candidate @ DecExamError::CandidateNotRegistered,
    )]
    pub registration: Account<'info, StudentRegistration>,

    /// This session's shared funding vault -- see vault.rs. Pays for
    /// `submission`'s rent via `load_or_init_submission`, not the
    /// candidate: a candidate's own wallet only ever needs enough for
    /// transaction fees, never the account rent, which is what actually
    /// made a no-show's stuck funding large enough to matter.
    #[account(
        mut,
        seeds = [VAULT_SEED, test_session.key().as_ref()],
        bump
    )]
    pub vault: SystemAccount<'info>,

    /// CHECK: deliberately `UncheckedAccount`, not `Account<'info,
    /// CandidateSubmission>`: this account may not exist yet on a
    /// candidate's first answer, and Anchor would try to validate/
    /// deserialize a typed account before the handler ever runs. `seeds`
    /// + `bump` here still verify the address and populate
    /// `ctx.bumps.submission`; `load_or_init_submission` does the actual
    /// existence check and, if needed, creation, checking the
    /// discriminator itself on the already-exists path via
    /// `CandidateSubmission::try_deserialize`.
    #[account(
        mut,
        seeds = [b"submission", test_session.key().as_ref(), candidate.key().as_ref()],
        bump
    )]
    pub submission: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}
