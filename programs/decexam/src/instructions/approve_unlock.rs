use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Any authorized signer (exam board / auditor / host institution) calls
/// this to register their approval of the unlock. Once enough signers have
/// approved (>= threshold) AND the scheduled start time has passed, anyone
/// can call `unlock_session` to actually flip the session open.
pub fn handler(ctx: Context<ApproveUnlock>) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    let signer_key = ctx.accounts.signer.key();

    require!(!test_session.is_unlocked, DecExamError::AlreadyUnlocked);
    require!(
        test_session.signers.contains(&signer_key),
        DecExamError::UnauthorizedSigner
    );
    require!(
        !test_session.approvals.contains(&signer_key),
        DecExamError::AlreadyApproved
    );

    test_session.approvals.push(signer_key);
    Ok(())
}

#[derive(Accounts)]
pub struct ApproveUnlock<'info> {
    pub signer: Signer<'info>,

    #[account(mut)]
    pub test_session: Account<'info, TestSession>,
}
