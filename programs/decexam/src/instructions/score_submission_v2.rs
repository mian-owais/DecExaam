use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Permissionless crank: scores one candidate once the key is out.
/// Deterministic and on-chain, so no one can delay or alter a single
/// result -- which is the whole claim the product rests on.
pub fn handler(ctx: Context<ScoreSubmissionV2>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(test_session.key_revealed, DecExamError::KeyNotRevealed);

    let submission = &mut ctx.accounts.submission;
    require!(!submission.scored, DecExamError::AlreadyScored);

    let mut score: u8 = 0;
    for (i, answer) in submission.answers.iter().enumerate() {
        // A blank is never correct. The key cannot contain 0xFF
        // (reveal_answer_key_v2 refuses it), so this is belt and braces.
        if *answer == UNANSWERED {
            continue;
        }
        if test_session.revealed_answer_key.get(i) == Some(answer) {
            score += 1;
        }
    }

    submission.score = score;
    submission.scored = true;
    Ok(())
}

#[derive(Accounts)]
pub struct ScoreSubmissionV2<'info> {
    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        mut,
        has_one = test_session,
    )]
    pub submission: Account<'info, CandidateSubmissionV2>,
}
