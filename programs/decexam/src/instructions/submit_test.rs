use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Candidate explicitly finalizes their submission before the exam window
/// closes on its own. Locking is immediate and irreversible: no further
/// `submit_answer` calls will succeed for this submission afterwards.
/// Works even if the candidate never answered anything (an all-blank
/// submission just scores zero).
pub fn handler(ctx: Context<SubmitTest>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );

    let submission = &mut ctx.accounts.submission;
    if submission.candidate == Pubkey::default() {
        submission.candidate = ctx.accounts.candidate.key();
        submission.test_session = test_session.key();
        submission.answers = vec![Vec::new(); test_session.question_count as usize];
        submission.timestamps = vec![0; test_session.question_count as usize];
        submission.locked = false;
        submission.score = 0;
        submission.scored = false;
        submission.bump = ctx.bumps.submission;
    }
    require!(!submission.locked, DecExamError::AlreadyLocked);

    submission.locked = true;
    Ok(())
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

    // Same dynamic sizing as SubmitAnswer -- see the comment there. A
    // candidate can call submit_test first (e.g. to lock in an all-blank
    // submission without ever answering), so this init_if_needed needs the
    // identical space expression.
    //
    // NOT vault-funded -- see SubmitAnswer's identical comment on why
    // `payer = <vault PDA>` was tried and reverted.
    #[account(
        init_if_needed,
        payer = candidate,
        space = CandidateSubmission::space_for(test_session.question_count, test_session.answer_byte_cap),
        seeds = [b"submission", test_session.key().as_ref(), candidate.key().as_ref()],
        bump
    )]
    pub submission: Account<'info, CandidateSubmission>,

    pub system_program: Program<'info, System>,
}
