use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::SessionClosed;
use crate::state::*;

/// Closes a session and returns its rent to whoever paid for it.
///
/// Two cases are allowed:
///
/// - **An unused draft**: still `Created`, with no registered students.
/// - **A finished exam**: results published and the dispute window over.
///   The session is what every certificate proves against, so closing it
///   gives that up; the creator chooses to. The dispute window is the
///   guarantee that nobody is cut off from challenging a result first.
///
/// Anything in between -- opened but not finished, or a draft that still
/// has students -- is refused.
///
/// Closing a finished session does not touch any candidate accounts that
/// are still open: `close_candidate` needs the session, so reclaim them
/// first. The program does not enforce that order (it cannot see which
/// accounts remain), but skipping it strands their rent.
pub fn handler(ctx: Context<CloseSession>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    let now = Clock::get()?.unix_timestamp;

    if test_session.results_published_at > 0 {
        let window_over = test_session
            .results_published_at
            .saturating_add(test_session.dispute_window_seconds as i64);
        require!(now >= window_over, DecExamError::DisputeWindowOpen);
    } else {
        require!(
            test_session.status == TestStatus::Created,
            DecExamError::AlreadyUnlocked
        );
        require!(
            test_session.submissions_count == 0,
            DecExamError::SessionHasCandidates
        );
    }

    emit!(SessionClosed {
        test_session: test_session.key(),
        authority: test_session.authority,
        closed_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct CloseSession<'info> {
    pub authority: Signer<'info>,

    #[account(mut, address = test_session.rent_payer @ DecExamError::UnauthorizedSigner)]
    pub rent_payer: SystemAccount<'info>,

    #[account(
        mut,
        close = rent_payer,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,
}
