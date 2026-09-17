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
        answer.len() <= test_session.answer_byte_cap as usize,
        DecExamError::AnswerTooLong
    );

    let now = Clock::get()?.unix_timestamp;
    let window_end = test_session.start_time + test_session.duration_seconds;
    require!(now <= window_end, DecExamError::ExamWindowClosed);
    // Stored relative to start_time so it fits in u32 -- see the
    // `timestamps` field doc comment on CandidateSubmission.
    let elapsed = (now - test_session.start_time).max(0) as u32;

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
    submission.timestamps[idx] = elapsed;
    Ok(())
}

#[derive(Accounts)]
#[instruction(question_index: u8, answer: Vec<u8>)]
pub struct SubmitAnswer<'info> {
    #[account(mut)]
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSession>,

    /// Proves this signer is the candidate registered for this session.
    ///
    /// No `seeds` constraint and no `roll_number` argument on purpose:
    /// `Account<StudentRegistration>` already establishes that this
    /// account is owned by this program and carries the right
    /// discriminator, so it can only have been created by
    /// `register_student`/`self_register_student`. The two `has_one`s then
    /// pin it to exactly this (session, signer) pair. Re-deriving the PDA
    /// would prove nothing further and would force a roll number into
    /// every answer transaction.
    #[account(
        has_one = test_session @ DecExamError::RegistrationSessionMismatch,
        has_one = candidate @ DecExamError::CandidateNotRegistered,
    )]
    pub registration: Account<'info, StudentRegistration>,

    // Sized to this session's actual question_count and answer_byte_cap,
    // not MAX_QUESTIONS/MAX_ANSWER_BYTES -- this account is paid for by the
    // student, so it's the single largest avoidable cost in the whole
    // program.
    //
    // NOT vault-funded: `payer = <vault PDA>` was tried and reverted --
    // Anchor's `init`/`init_if_needed` codegen in this anchor-lang version
    // always signs the create/transfer CPI with the *target* account's own
    // seeds (`submission`'s), never the payer's, so when the payer is also
    // a PDA there is no way to attach its required signature through this
    // sugar. The runtime correctly rejects the result as PrivilegeEscalation.
    // A working vault-funded design would need a hand-written CPI (raw
    // `create_account` signed with the vault's own seeds, then manual field
    // initialization) bypassing `init` entirely -- real scope, not attempted
    // here. `fund_vault`/`withdraw_vault_surplus` remain as working,
    // tested, standalone instructions for a future pass at that.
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
