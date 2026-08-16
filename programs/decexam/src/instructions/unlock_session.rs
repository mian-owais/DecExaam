use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::SessionUnlocked;
use crate::state::*;

/// Permissionless: anyone can trigger the unlock once conditions are met.
/// This intentionally requires no signer beyond whoever pays the tx fee,
/// because the *conditions* (threshold approvals + on-chain clock) are
/// what actually gates access, not who happens to submit the transaction.
pub fn handler(ctx: Context<UnlockSession>) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    require!(!test_session.is_unlocked, DecExamError::AlreadyUnlocked);

    let now = Clock::get()?.unix_timestamp;
    let threshold_met = (test_session.approvals.len() as u8) >= test_session.threshold;
    let time_reached = now >= test_session.start_time;

    require!(
        threshold_met && time_reached,
        DecExamError::UnlockConditionsNotMet
    );

    test_session.is_unlocked = true;
    test_session.status = TestStatus::Unlocked;

    emit!(SessionUnlocked {
        test_session: test_session.key(),
        approvals_count: test_session.approvals.len() as u8,
        threshold: test_session.threshold,
        unlocked_at: now,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct UnlockSession<'info> {
    #[account(mut)]
    pub test_session: Account<'info, TestSession>,
}
