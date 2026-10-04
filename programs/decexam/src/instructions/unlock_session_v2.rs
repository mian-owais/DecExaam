use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::SessionUnlocked;
use crate::state::*;

/// Opens the exam window once enough listed signers have approved and
/// `start_time` has arrived. Permissionless: the conditions are all
/// on-chain, so anyone may trigger the transition and no one can hold it
/// back.
pub fn handler(ctx: Context<UnlockSessionV2>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let test_session = &mut ctx.accounts.test_session;

    require!(!test_session.is_unlocked, DecExamError::AlreadyUnlocked);
    require!(
        test_session.approval_bitmap.count_ones() as u8 >= test_session.threshold,
        DecExamError::UnlockConditionsNotMet
    );
    require!(
        now >= test_session.start_time,
        DecExamError::UnlockConditionsNotMet
    );

    test_session.is_unlocked = true;
    test_session.status = TestStatus::Unlocked;

    emit!(SessionUnlocked {
        test_session: test_session.key(),
        approvals_count: test_session.approval_bitmap.count_ones() as u8,
        threshold: test_session.threshold,
        unlocked_at: now,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct UnlockSessionV2<'info> {
    #[account(mut)]
    pub test_session: Account<'info, TestSessionV2>,
}
