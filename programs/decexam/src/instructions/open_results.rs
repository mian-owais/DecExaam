use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Creates the accumulator the results tree is built in.
///
/// Must land before any `score_submission_v2`, which is why scoring
/// takes the accumulator as a required account: every scored submission
/// is then guaranteed to be in the tree, and `publish_results` can treat
/// "count equals submissions_count" as proof that nobody was left out.
///
/// Send it in its own transaction after the reveal confirms. `sendBatch`
/// dispatches chunks concurrently, so instruction order inside one batch
/// is not guaranteed -- the existing finalize flow relies on that
/// ordering by accident today.
pub fn handler(ctx: Context<OpenResults>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(test_session.key_revealed, DecExamError::KeyNotRevealed);
    require!(
        test_session.results_published_at == 0,
        DecExamError::ResultsAlreadyPublished
    );

    let acc = &mut ctx.accounts.accumulator;
    acc.layout_version = 2;
    acc.test_session = test_session.key();
    acc.count = 0;
    acc.frontier = [[0u8; 32]; crate::merkle::TREE_DEPTH];
    acc.bump = ctx.bumps.accumulator;
    Ok(())
}

#[derive(Accounts)]
pub struct OpenResults<'info> {
    #[account(mut, address = test_session.rent_payer @ DecExamError::UnauthorizedSigner)]
    pub payer: Signer<'info>,

    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        init,
        payer = payer,
        space = ResultsAccumulator::space(),
        seeds = [b"results", test_session.key().as_ref()],
        bump
    )]
    pub accumulator: Account<'info, ResultsAccumulator>,

    pub system_program: Program<'info, System>,
}
