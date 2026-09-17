use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;
use crate::vault::{load_or_init_submission, write_submission, VAULT_SEED};

/// Candidate explicitly finalizes their submission before the exam window
/// closes on its own. Locking is immediate and irreversible: no further
/// `submit_answer` calls will succeed for this submission afterwards.
/// Works even if the candidate never answered anything (an all-blank
/// submission just scores zero). See `submit_answer.rs`/vault.rs for why
/// the submission account is vault-funded via a hand-written CPI rather
/// than Anchor's `init_if_needed` sugar.
pub fn handler(ctx: Context<SubmitTest>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );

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
    require!(!submission.locked, DecExamError::AlreadyLocked);

    submission.locked = true;

    write_submission(&ctx.accounts.submission.to_account_info(), &submission)
}

#[derive(Accounts)]
pub struct SubmitTest<'info> {
    #[account(mut)]
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSession>,

    /// Same registration binding as `SubmitAnswer` -- see the reasoning
    /// there for why this needs no `seeds` constraint. Required here too
    /// because `submit_test` can create the submission account on its own
    /// (an all-blank lock-in without ever calling `submit_answer`), so
    /// leaving it unbound would reopen the same hole.
    #[account(
        has_one = test_session @ DecExamError::RegistrationSessionMismatch,
        has_one = candidate @ DecExamError::CandidateNotRegistered,
    )]
    pub registration: Account<'info, StudentRegistration>,

    /// See `SubmitAnswer`'s identical field.
    #[account(
        mut,
        seeds = [VAULT_SEED, test_session.key().as_ref()],
        bump
    )]
    pub vault: SystemAccount<'info>,

    /// CHECK: see `SubmitAnswer`'s identical field -- `submit_test` can
    /// be the very first call for a candidate (an all-blank lock-in), so
    /// it needs the same possibly-not-yet-existing handling, and the same
    /// discriminator check on the already-exists path inside
    /// `load_or_init_submission`.
    #[account(
        mut,
        seeds = [b"submission", test_session.key().as_ref(), candidate.key().as_ref()],
        bump
    )]
    pub submission: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}
