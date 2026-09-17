use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Any authorized signer records approval for revealing the answer key,
/// once the exam has ended. `reveal_answer_key` will not accept a single
/// chunk until `threshold` of these have accumulated, so this is a real
/// gate, not bookkeeping.
///
/// Also accepted in `RevealMissed`: if the deadline lapsed before enough
/// signers approved, they must still be able to approve afterwards, or the
/// late reveal `reveal_answer_key` deliberately allows would be
/// unreachable and the key would be locked away permanently.
pub fn handler(ctx: Context<ApproveReveal>) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    let signer_key = ctx.accounts.signer.key();

    require!(
        test_session.status == TestStatus::Ended || test_session.status == TestStatus::RevealMissed,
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
