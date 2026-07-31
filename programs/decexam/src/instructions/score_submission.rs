use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Permissionless "crank" instruction: anyone (typically the frontend,
/// automatically, right after reveal) can trigger scoring for a given
/// candidate's submission once the answer key has been revealed. Scoring
/// logic is fully deterministic and on-chain, so there is no room for a
/// human to selectively delay or alter one candidate's result.
pub fn handler(ctx: Context<ScoreSubmission>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(test_session.key_revealed, DecExamError::KeyNotRevealed);

    let submission = &mut ctx.accounts.submission;
    require!(!submission.scored, DecExamError::AlreadyScored);

    let mut score: u16 = 0;
    for (i, ans) in submission.answers.iter().enumerate() {
        if ans.is_empty() {
            continue;
        }
        if let Some(key) = test_session.revealed_answer_key.get(i) {
            if key.accepted.iter().any(|accepted| accepted == ans) {
                score += 1;
            }
        }
    }

    submission.score = score;
    submission.scored = true;
    Ok(())
}

#[derive(Accounts)]
pub struct ScoreSubmission<'info> {
    pub test_session: Account<'info, TestSession>,

    #[account(
        mut,
        has_one = test_session,
    )]
    pub submission: Account<'info, CandidateSubmission>,
}
