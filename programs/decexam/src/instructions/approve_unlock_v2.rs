use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// A listed signer approves unlocking. v1 pushed the signer's pubkey onto
/// a `Vec<Pubkey>` sized for `MAX_SIGNERS`; v2 sets their bit, which is
/// the same information in one byte instead of 164.
pub fn handler(ctx: Context<ApproveUnlockV2>) -> Result<()> {
    let signer = ctx.accounts.signer.key();
    let test_session = &mut ctx.accounts.test_session;

    require!(!test_session.is_unlocked, DecExamError::AlreadyUnlocked);

    let index = test_session
        .signers
        .iter()
        .position(|s| *s == signer)
        .ok_or(DecExamError::UnauthorizedSigner)?;

    let bit = 1u8 << index;
    require!(
        test_session.approval_bitmap & bit == 0,
        DecExamError::AlreadyApproved
    );
    test_session.approval_bitmap |= bit;

    Ok(())
}

#[derive(Accounts)]
pub struct ApproveUnlockV2<'info> {
    #[account(mut)]
    pub test_session: Account<'info, TestSessionV2>,

    pub signer: Signer<'info>,
}
