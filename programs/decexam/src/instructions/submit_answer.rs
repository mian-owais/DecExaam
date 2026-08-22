use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Candidate submits (or changes) their answer for any question, in any
/// order -- there is no "current question" anymore; every question is
/// available for the whole exam window. The submission account is created
/// lazily on first answer (PDA per candidate per test session). Answers
/// are upserted by index and timestamped by the on-chain clock for later
/// audit against camera/invigilation footage.
pub fn handler(ctx: Context<SubmitAnswer>, question_index: u8, answer: Vec<u8>) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Unlocked,
        DecExamError::SessionNotUnlocked
    );
    require!(
        question_index < test_session.question_count,
        DecExamError::WrongQuestionIndex
    );
    require!(
        answer.len() <= MAX_ANSWER_BYTES,
        DecExamError::AnswerTooLong
    );

    let now = Clock::get()?.unix_timestamp;
    let window_end = test_session.start_time + test_session.duration_seconds;
    require!(now <= window_end, DecExamError::ExamWindowClosed);

    let submission = &mut ctx.accounts.submission;
    if submission.candidate == Pubkey::default() {
        submission.candidate = ctx.accounts.candidate.key();
        submission.test_session = test_session.key();
        submission.answers = vec![Vec::new(); test_session.question_count as usize];
        submission.timestamps = vec![0; test_session.question_count as usize];
        submission.locked = false;
        submission.score = 0;
        submission.scored = false;
        submission.bump = ctx.bumps.submission;
    }
    require!(!submission.locked, DecExamError::SubmissionLocked);

    let idx = question_index as usize;
    submission.answers[idx] = answer;
    submission.timestamps[idx] = now;
    Ok(())
}

#[derive(Accounts)]
#[instruction(question_index: u8, answer: Vec<u8>)]
pub struct SubmitAnswer<'info> {
    #[account(mut)]
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSession>,

    // Sized to this session's actual question_count, not MAX_QUESTIONS --
    // this account is paid for by the student, so it's the single largest
    // avoidable cost in the whole program.
    #[account(
        init_if_needed,
        payer = candidate,
        space = CandidateSubmission::space_for(test_session.question_count),
        seeds = [b"submission", test_session.key().as_ref(), candidate.key().as_ref()],
        bump
    )]
    pub submission: Account<'info, CandidateSubmission>,

    pub system_program: Program<'info, System>,
}
