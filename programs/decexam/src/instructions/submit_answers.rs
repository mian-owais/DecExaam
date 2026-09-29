use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// One answer in a batch: which question, and the canonical answer bytes.
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct AnswerEntry {
    pub question_index: u8,
    pub answer: Vec<u8>,
}

/// Candidate submits (or changes) answers for any questions, in any order
/// -- there is no "current question"; every question is available for the
/// whole exam window. The submission account is created lazily on first
/// call (PDA per candidate per test session). Answers are upserted by
/// index and timestamped by the on-chain clock for later audit against
/// camera/invigilation footage.
///
/// Takes a batch rather than one answer per call. A candidate's paper used
/// to cost one transaction per question, and the client's batching of
/// those was bounded by how many separate instructions fit in a
/// transaction; a whole 120-question paper now fits in a single
/// instruction at the answer-byte-cap this app actually produces.
///
/// Deliberately NOT modelled on `reveal_answer_key`'s `start_index`
/// chunking contract, which is append-only and strictly ordered. Answers
/// are sparse upserts written in whatever order the candidate works in --
/// and re-written when they change their mind -- so the index travels with
/// each entry instead. That also makes the instruction naturally
/// idempotent and safely repeatable, which is what lets the client split a
/// paper across transactions when `answer_byte_cap` is large enough to
/// need it.
///
/// Locking stays in `submit_test` and is not folded in here. `submit_test`
/// deliberately does not check the exam window, so that a submission can
/// still be locked once the deadline has passed; combining the two would
/// force one window policy onto both, and re-break the case where a late
/// flush left a paper permanently unlocked.
pub fn handler(ctx: Context<SubmitAnswers>, entries: Vec<AnswerEntry>) -> Result<()> {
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
    // must leave the submission exactly as it was -- a partially-applied
    // paper would be worse than a refused one, because nothing downstream
    // could tell the two apart.
    for entry in entries.iter() {
        require!(
            entry.question_index < test_session.question_count,
            DecExamError::WrongQuestionIndex
        );
        require!(
            entry.answer.len() <= test_session.answer_byte_cap as usize,
            DecExamError::AnswerTooLong
        );
    }

    let now = Clock::get()?.unix_timestamp;
    let window_end = test_session.start_time + test_session.duration_seconds;
    require!(now <= window_end, DecExamError::ExamWindowClosed);
    // Stored relative to start_time so it fits in u32 -- see the
    // `timestamps` field doc comment on CandidateSubmission. One clock read
    // for the batch: these answers did arrive together, and the field stays
    // per-question so the client's per-question "is the chain or my local
    // draft newer" merge still resolves each question independently.
    let elapsed = (now - test_session.start_time).max(0) as u32;

    let submission = &mut ctx.accounts.submission;
    submission.init_if_fresh(
        ctx.accounts.candidate.key(),
        test_session.key(),
        test_session.question_count,
        ctx.bumps.submission,
    );
    require!(!submission.locked, DecExamError::SubmissionLocked);

    for entry in entries {
        let idx = entry.question_index as usize;
        submission.answers[idx] = entry.answer;
        submission.timestamps[idx] = elapsed;
    }
    Ok(())
}

#[derive(Accounts)]
pub struct SubmitAnswers<'info> {
    #[account(mut)]
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSession>,

    // Sized to this session's actual question_count and answer_byte_cap,
    // not MAX_QUESTIONS/MAX_ANSWER_BYTES -- this account is paid for by the
    // student, so it's the single largest avoidable cost in the whole
    // program. Writing every answer at once needs no more room than writing
    // them one at a time: `space_for` already reserves `answer_byte_cap`
    // per slot unconditionally, so there is no realloc here.
    #[account(
        init_if_needed,
        payer = candidate,
        space = CandidateSubmission::space_for(test_session.question_count, test_session.answer_byte_cap),
        seeds = [b"submission", test_session.key().as_ref(), candidate.key().as_ref()],
        bump
    )]
    pub submission: Account<'info, CandidateSubmission>,

    pub system_program: Program<'info, System>,
}
