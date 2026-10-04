use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::CandidateClosed;
use crate::state::*;

/// Reclaims a candidate's registration and submission once the results
/// are published and the dispute window has passed.
///
/// This is the instruction the whole cost exercise exists for: in v1
/// those accounts had no close at all, so ~0.39 SOL per hundred students
/// was spent and never came back.
///
/// Permissionless, because the refund destination is fixed by the
/// session rather than by whoever signs. Anyone may crank it, from any
/// wallet, and the rent still goes to the party that put it up -- which
/// also means a creator who never comes back does not strand a sponsor's
/// deposit.
pub fn handler(ctx: Context<CloseCandidate>, _roll_number: u32) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.results_published_at > 0,
        DecExamError::ResultsNotPublished
    );

    let now = Clock::get()?.unix_timestamp;
    let opens_at = test_session
        .results_published_at
        .saturating_add(test_session.dispute_window_seconds as i64);
    require!(now >= opens_at, DecExamError::DisputeWindowOpen);

    emit!(CandidateClosed {
        test_session: test_session.key(),
        roll_number: ctx.accounts.submission.roll_number,
        closed_at: now,
    });

    Ok(())
}

#[derive(Accounts)]
#[instruction(roll_number: u32)]
pub struct CloseCandidate<'info> {
    /// Whoever cranks this. Pays the fee, receives nothing.
    pub cranker: Signer<'info>,

    /// The address the submission's `rent_payer_kind` names. Resolved in
    /// the constraint below rather than trusted, so a cranker cannot
    /// point the refund at themselves.
    #[account(
        mut,
        address = submission.rent_payer_kind.refund_target(
            test_session.authority,
            test_session.rent_payer,
            submission.candidate,
        ) @ DecExamError::UnauthorizedSigner
    )]
    pub rent_payer: SystemAccount<'info>,

    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        mut,
        close = rent_payer,
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump = registration.bump,
    )]
    pub registration: Account<'info, StudentRegistration>,

    #[account(
        mut,
        close = rent_payer,
        has_one = test_session,
        constraint = submission.roll_number == roll_number @ DecExamError::WrongQuestionIndex,
        seeds = [b"submission2", test_session.key().as_ref(), submission.candidate.as_ref()],
        bump = submission.bump,
    )]
    pub submission: Account<'info, CandidateSubmissionV2>,
}
