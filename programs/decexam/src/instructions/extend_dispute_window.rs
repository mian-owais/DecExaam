use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Lengthens the dispute window. Increase only.
///
/// An authority facing a contested result can give students more time;
/// it can never give them less, which is what stops the window being
/// shortened to nothing the moment a dispute appears.
pub fn handler(ctx: Context<ExtendDisputeWindow>, new_window_seconds: u32) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    require!(
        new_window_seconds > test_session.dispute_window_seconds,
        DecExamError::InvalidDisputeWindow
    );
    require!(
        new_window_seconds <= MAX_DISPUTE_WINDOW_SECONDS,
        DecExamError::InvalidDisputeWindow
    );
    test_session.dispute_window_seconds = new_window_seconds;
    Ok(())
}

#[derive(Accounts)]
pub struct ExtendDisputeWindow<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSessionV2>,
}
