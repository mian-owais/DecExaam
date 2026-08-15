use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Authority closes a TestSession account it no longer wants (e.g. a
/// mistaken or test creation), refunding its rent. Doesn't touch any
/// StudentRegistration/CandidateSubmission/Certificate accounts scoped to
/// it -- those are independent accounts and simply become orphaned
/// (referencing a session pubkey that no longer resolves to anything) if
/// any exist; this is a cleanup tool for empty/junk sessions, not a
/// generalized cascade-delete.
pub fn handler(_ctx: Context<CloseSession>) -> Result<()> {
    Ok(())
}

#[derive(Accounts)]
pub struct CloseSession<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        close = authority,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,
}
