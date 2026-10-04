use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::ResultsPublished;
use crate::merkle;
use crate::state::*;

/// Writes the results root onto the session and closes the accumulator.
///
/// Permissionless. The preconditions are all on-chain, so no one can
/// withhold publication -- and the count check is what makes the root
/// mean something: it must cover every registered candidate, so an
/// authority cannot publish a tree with an inconvenient student missing
/// and still have it accepted.
pub fn handler(ctx: Context<PublishResults>) -> Result<()> {
    let accumulator = &ctx.accounts.accumulator;
    let test_session = &ctx.accounts.test_session;

    require!(
        test_session.status == TestStatus::Completed,
        DecExamError::TestNotEnded
    );
    require!(
        test_session.results_published_at == 0,
        DecExamError::ResultsAlreadyPublished
    );
    require!(
        accumulator.count == test_session.submissions_count,
        DecExamError::ResultsIncomplete
    );

    let tree_root = merkle::root(&accumulator.frontier, accumulator.count as u32);
    let published = merkle::published_root(&tree_root, accumulator.count);
    let now = Clock::get()?.unix_timestamp;

    let test_session = &mut ctx.accounts.test_session;
    test_session.results_root = published;
    test_session.results_count = accumulator.count;
    test_session.results_published_at = now;

    emit!(ResultsPublished {
        test_session: test_session.key(),
        results_root: published,
        results_count: test_session.results_count,
        published_at: now,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct PublishResults<'info> {
    /// Gets the accumulator's rent back. Not a signer -- publication is
    /// permissionless, and the destination is fixed by the session, so
    /// whoever sends the transaction cannot redirect it.
    #[account(mut, address = test_session.rent_payer @ DecExamError::UnauthorizedSigner)]
    pub rent_payer: SystemAccount<'info>,

    #[account(mut)]
    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        mut,
        close = rent_payer,
        has_one = test_session,
        seeds = [b"results", test_session.key().as_ref()],
        bump = accumulator.bump,
    )]
    pub accumulator: Account<'info, ResultsAccumulator>,
}
