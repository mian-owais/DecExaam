use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::ResultLeafAppended;
use crate::merkle::{self, ResultLeaf};
use crate::state::*;

/// Permissionless crank: scores one candidate and appends their result
/// to the session's Merkle tree.
///
/// Scoring and appending are one instruction on purpose. The root has to
/// cover exactly the scores the program computed -- if an authority
/// could hand in a finished root, it could hand in a different one, and
/// the certificates would prove nothing. Taking the accumulator as a
/// required account also means every scored submission is in the tree,
/// which is what lets `publish_results` treat a count match as proof
/// that nobody was left out.
pub fn handler(ctx: Context<ScoreSubmissionV2>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(test_session.key_revealed, DecExamError::KeyNotRevealed);
    require!(
        test_session.results_published_at == 0,
        DecExamError::ResultsAlreadyPublished
    );

    let submission = &mut ctx.accounts.submission;
    require!(!submission.scored, DecExamError::AlreadyScored);

    let mut score: u8 = 0;
    let mut attempted = submission.locked;
    for (i, answer) in submission.answers.iter().enumerate() {
        // A blank never scores. The key cannot contain 0xFF
        // (reveal_answer_key_v2 refuses it), so this is belt and braces.
        if *answer == UNANSWERED {
            continue;
        }
        attempted = true;
        if test_session.revealed_answer_key.get(i) == Some(answer) {
            score += 1;
        }
    }

    submission.score = score;
    submission.scored = true;

    let time_taken = submission.timestamps.iter().copied().max().unwrap_or(0);
    let leaf = ResultLeaf {
        test_session: test_session.key(),
        candidate: submission.candidate,
        roll_number: submission.roll_number,
        name: &ctx.accounts.registration.name,
        question_count: test_session.question_count,
        score,
        attempted,
        time_taken,
        answers: &submission.answers,
        timestamps: &submission.timestamps,
    };
    let leaf_hash = leaf.hash();

    let accumulator = &mut ctx.accounts.accumulator;
    let index = accumulator.count;
    merkle::append(&mut accumulator.frontier, index as u32, leaf_hash)
        .map_err(|_| error!(DecExamError::TooManyItems))?;
    accumulator.count = index.saturating_add(1);

    // Emitted through CPI rather than `emit!`: ten of these in one
    // transaction would be about 7.5 KB of base64 program log, close
    // enough to the 10 KB truncation limit to lose leaves -- and these
    // events are the fallback source for rebuilding proofs once the
    // submissions are closed.
    emit_cpi!(ResultLeafAppended {
        test_session: test_session.key(),
        leaf_index: index,
        roll_number: submission.roll_number,
        candidate: submission.candidate,
        name: ctx.accounts.registration.name.clone(),
        score,
        question_count: test_session.question_count,
        attempted,
        time_taken,
        answers: submission.answers.clone(),
        timestamps: submission.timestamps.clone(),
    });

    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct ScoreSubmissionV2<'info> {
    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        mut,
        has_one = test_session,
    )]
    pub submission: Account<'info, CandidateSubmissionV2>,

    /// Supplies the student's name for the leaf. Seeded on the roll
    /// number the submission itself carries, so a cranker cannot pair a
    /// submission with somebody else's registration.
    #[account(
        seeds = [b"roster", test_session.key().as_ref(), &submission.roll_number.to_le_bytes()],
        bump = registration.bump,
    )]
    pub registration: Account<'info, StudentRegistration>,

    #[account(
        mut,
        has_one = test_session,
        seeds = [b"results", test_session.key().as_ref()],
        bump = accumulator.bump,
    )]
    pub accumulator: Account<'info, ResultsAccumulator>,
}
