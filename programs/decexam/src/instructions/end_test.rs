use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Closes the exam window once its time has elapsed. Permissionless --
/// the deadline is on-chain, so nobody can hold the transition open or
/// force it early.
pub fn handler(ctx: Context<EndTest>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let test_session = &mut ctx.accounts.test_session;

    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );
    let window_end = test_session.start_time + test_session.duration_seconds;
    require!(now > window_end, DecExamError::ExamWindowStillOpen);

    test_session.status = TestStatus::Ended;
    Ok(())
}

#[derive(Accounts)]
pub struct EndTest<'info> {
    #[account(mut)]
    pub test_session: Account<'info, TestSession>,
}
