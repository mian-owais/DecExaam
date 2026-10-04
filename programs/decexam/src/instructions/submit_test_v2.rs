use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Candidate ends their own attempt early. Once locked the paper is
/// final, even if the window is still open.
pub fn handler(ctx: Context<SubmitTestV2>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );

    let submission = &mut ctx.accounts.submission;
    require!(!submission.locked, DecExamError::AlreadyLocked);
    submission.locked = true;

    Ok(())
}

#[derive(Accounts)]
pub struct SubmitTestV2<'info> {
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        mut,
        has_one = test_session,
        has_one = candidate,
        seeds = [b"submission2", test_session.key().as_ref(), candidate.key().as_ref()],
        bump = submission.bump,
    )]
    pub submission: Account<'info, CandidateSubmissionV2>,
}
