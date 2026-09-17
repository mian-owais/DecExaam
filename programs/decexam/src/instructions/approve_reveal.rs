use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Any authorized signer records approval for revealing the answer key,
/// once the exam has ended. Historical/optional: `reveal_answer_key` no
/// longer requires any `reveal_approvals` threshold to succeed (multi-sig
/// only ever gates `unlock_session` -- the session authority can reveal,
/// score, and certify entirely on their own). Kept as a no-op-safe
/// instruction rather than removed outright, since deleting it would be a
/// breaking IDL change for no behavioral benefit.
pub fn handler(ctx: Context<ApproveReveal>) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    let signer_key = ctx.accounts.signer.key();

    require!(
        test_session.status == TestStatus::Ended,
        DecExamError::TestNotEnded
    );
    require!(
        test_session.signers.contains(&signer_key),
        DecExamError::UnauthorizedSigner
    );
    require!(
        !test_session.reveal_approvals.contains(&signer_key),
        DecExamError::AlreadyApproved
    );

    test_session.reveal_approvals.push(signer_key);
    Ok(())
}

#[derive(Accounts)]
pub struct ApproveReveal<'info> {
    pub signer: Signer<'info>,

    #[account(mut)]
    pub test_session: Account<'info, TestSession>,
}
