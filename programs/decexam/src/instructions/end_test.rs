use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Permissionless: anyone can flip the session to `Ended` once the shared
/// exam window (`start_time..start_time+duration_seconds`) has closed.
/// There is nothing left to "release" -- every question has been available
/// since unlock -- so this is purely a time gate, same spirit as
/// `unlock_session`.
pub fn handler(ctx: Context<EndTest>) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );

    let now = Clock::get()?.unix_timestamp;
    let window_end = test_session.start_time + test_session.duration_seconds;
    require!(now >= window_end, DecExamError::ExamWindowStillOpen);

    test_session.status = TestStatus::Ended;
    Ok(())
}

#[derive(Accounts)]
pub struct EndTest<'info> {
    #[account(mut)]
    pub test_session: Account<'info, TestSession>,
}
