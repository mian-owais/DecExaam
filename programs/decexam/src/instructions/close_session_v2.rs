use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::SessionClosed;
use crate::state::*;

/// Discards a session that was never used, returning its rent to
/// whoever paid for it.
///
/// Only while `Created` and with no registrations. A v2 session is the
/// permanent record every certificate verifies against -- once an exam
/// has begun, the ~0.004 SOL it holds is the cheapest thing in the design
/// to keep forever, and closing it would strand every result that points
/// at it. v1's `close_session` had no such guard and would happily orphan
/// a finished exam's registrations, submissions and certificates.
pub fn handler(ctx: Context<CloseSessionV2>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Created,
        DecExamError::AlreadyUnlocked
    );
    require!(
        test_session.submissions_count == 0,
        DecExamError::SessionHasCandidates
    );

    emit!(SessionClosed {
        test_session: test_session.key(),
        authority: test_session.authority,
        closed_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct CloseSessionV2<'info> {
    pub authority: Signer<'info>,

    #[account(mut, address = test_session.rent_payer @ DecExamError::UnauthorizedSigner)]
    pub rent_payer: SystemAccount<'info>,

    #[account(
        mut,
        close = rent_payer,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSessionV2>,
}
