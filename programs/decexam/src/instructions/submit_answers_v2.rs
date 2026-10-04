use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// One answer in a batch. Two bytes, against v1's six: the answer is a
/// single byte rather than a length-prefixed `Vec<u8>`, because mcq and
/// trueFalse are the only question types and both encode to exactly one.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct AnswerEntryV2 {
    pub question_index: u8,
    /// `UNANSWERED` (0xFF) clears a previously given answer. Every other
    /// value is stored as-is.
    pub answer: u8,
}

/// Candidate writes or changes answers, in any order, for as long as the
/// window is open. The submission account already exists -- the payer
/// created it at registration -- so this instruction never allocates and
/// the student's wallet only ever pays fees.
pub fn handler(ctx: Context<SubmitAnswersV2>, entries: Vec<AnswerEntryV2>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );
    require!(
        entries.len() <= test_session.question_count as usize,
        DecExamError::TooManyItems
    );

    // Validate the whole batch before writing any of it. A rejected batch
    // must leave the paper exactly as it was: a partially applied one
    // would be worse than a refused one, because nothing downstream could
    // tell the two apart.
    for entry in entries.iter() {
        require!(
            entry.question_index < test_session.question_count,
            DecExamError::WrongQuestionIndex
        );
    }

    let now = Clock::get()?.unix_timestamp;
    let window_end = test_session.start_time + test_session.duration_seconds;
    require!(now <= window_end, DecExamError::ExamWindowClosed);

    // Seconds since start_time, which `initialize_test_session_v2` bounds
    // to MAX_DURATION_SECONDS so this always fits. Clamped anyway: a
    // saturating cast is cheaper than trusting that invariant from here.
    let elapsed = (now - test_session.start_time).clamp(0, MAX_DURATION_SECONDS) as u16;

    let submission = &mut ctx.accounts.submission;
    require!(!submission.locked, DecExamError::SubmissionLocked);

    for entry in entries {
        let idx = entry.question_index as usize;
        submission.answers[idx] = entry.answer;
        submission.timestamps[idx] = elapsed;
    }

    Ok(())
}

#[derive(Accounts)]
pub struct SubmitAnswersV2<'info> {
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        mut,
        has_one = test_session,
        has_one = candidate,
        seeds = [b"submission2", test_session.key().as_ref(), candidate.key().as_ref()],
        bump = submission.bump,
    )]
    pub submission: Account<'info, CandidateSubmissionV2>,
}
