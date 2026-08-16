use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::SessionClosed;
use crate::state::*;

/// Authority closes a TestSession account it no longer wants (e.g. a
/// mistaken or test creation), refunding its rent. Doesn't touch any
/// StudentRegistration/CandidateSubmission/Certificate accounts scoped to
/// it -- those are independent accounts and simply become orphaned
/// (referencing a session pubkey that no longer resolves to anything) if
/// any exist; this is a cleanup tool for empty/junk sessions, not a
/// generalized cascade-delete.
pub fn handler(ctx: Context<CloseSession>) -> Result<()> {
    // `close = authority` on `test_session` runs after this handler
    // returns, so reading its key here is safe.
    emit!(SessionClosed {
        test_session: ctx.accounts.test_session.key(),
        authority: ctx.accounts.authority.key(),
        closed_at: Clock::get()?.unix_timestamp,
    });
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
