use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Any authorized signer approves revealing the answer key, once the exam
/// has ended. Independent from `approve_unlock`'s `approvals` list --
/// `reveal_answer_key` is the single most sensitive action in the program
/// (it's what turns the committed key into a public, scorable one), so it
/// gets its own threshold gate against the same `signers`/`threshold`
/// rather than reusing an approval that only ever meant "I approve
/// unlocking".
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
