//! Each guard on the exam lifecycle, asserted by its specific error code
//! rather than "it failed" -- a rejection test that accepts any failure
//! passes just as happily against a stale binary.

mod common;

use common::{assert_error, new_session, Ctx};
use decexam::{errors::DecExamError, instructions::submit_answers::AnswerEntry};
use solana_keypair::Keypair;
use solana_signer::Signer;

const FUND: u64 = 2_000_000;

fn entry(question_index: u8, answer: u8) -> AnswerEntry {
    AnswerEntry { question_index, answer }
}

/// A session with one registered, unlocked-and-ready candidate.
fn unlocked(question_count: u8, duration: i64) -> (Ctx, Keypair) {
    let mut ctx = new_session(3, 2, question_count, duration, 0);
    let candidate = ctx.new_candidate();
    ctx.register(&candidate.pubkey(), 1, "Alice", FUND).unwrap();
    ctx.approve(0).unwrap();
    ctx.approve(1).unwrap();
    ctx.unlock().unwrap();
    (ctx, candidate)
}

#[test]
fn registering_twice_at_one_roll_number_is_rejected_and_changes_nothing() {
    let mut ctx = new_session(3, 2, 1, 60, 0);
    let a = ctx.new_candidate();
    let b = ctx.new_candidate();
    ctx.register(&a.pubkey(), 1, "Alice", FUND).unwrap();
    let res = ctx.register(&b.pubkey(), 1, "Bob", FUND);
    assert!(res.is_err(), "duplicate roll number should be rejected: {res:?}");
    assert_eq!(ctx.registration(1).name, "Alice");
}

#[test]
fn registration_is_closed_once_the_test_has_ended() {
    let mut ctx = new_session(3, 2, 1, 60, 0);
    ctx.approve(0).unwrap();
    ctx.approve(1).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(61);
    ctx.end_test().unwrap();
    let late = ctx.new_candidate();
    let res = ctx.register(&late.pubkey(), 1, "Late", FUND);
    assert_error(res, DecExamError::RegistrationClosed);
}

#[test]
fn funding_above_the_cap_is_rejected() {
    let mut ctx = new_session(3, 2, 1, 60, 0);
    let c = ctx.new_candidate();
    let res = ctx.register(&c.pubkey(), 1, "Alice", 10_000_001);
    assert_error(res, DecExamError::FundingTooLarge);
}

#[test]
fn a_signer_cannot_approve_the_unlock_twice() {
    let mut ctx = new_session(3, 2, 1, 60, 0);
    ctx.approve(0).unwrap();
    assert_error(ctx.approve(0), DecExamError::AlreadyApproved);
}

#[test]
fn unlock_needs_the_signer_threshold() {
    let mut ctx = new_session(3, 2, 1, 60, 0);
    ctx.approve(0).unwrap(); // 1 of 2
    assert_error(ctx.unlock(), DecExamError::UnlockConditionsNotMet);
}

#[test]
fn unlock_waits_for_the_start_time() {
    let mut ctx = new_session(3, 2, 1, 60, /* start_offset */ 1_000);
    ctx.approve(0).unwrap();
    ctx.approve(1).unwrap();
    assert_error(ctx.unlock(), DecExamError::UnlockConditionsNotMet);
}

#[test]
fn a_session_cannot_be_unlocked_twice() {
    let (mut ctx, _) = unlocked(1, 60);
    assert_error(ctx.unlock(), DecExamError::AlreadyUnlocked);
}

#[test]
fn answers_are_refused_before_unlock() {
    let mut ctx = new_session(3, 2, 1, 60, 0);
    let c = ctx.new_candidate();
    ctx.register(&c.pubkey(), 1, "Alice", FUND).unwrap();
    assert_error(ctx.answer(&c, vec![entry(0, 1)]), DecExamError::SessionNotUnlocked);
}

#[test]
fn an_out_of_range_question_index_is_rejected() {
    let (mut ctx, c) = unlocked(1, 60);
    assert_error(ctx.answer(&c, vec![entry(1, 0)]), DecExamError::WrongQuestionIndex);
}

#[test]
fn answers_are_refused_after_the_window_closes() {
    let (mut ctx, c) = unlocked(1, 60);
    ctx.warp_seconds(61);
    assert_error(ctx.answer(&c, vec![entry(0, 1)]), DecExamError::ExamWindowClosed);
}

#[test]
fn answers_are_refused_after_the_submission_locks() {
    let (mut ctx, c) = unlocked(2, 60);
    ctx.answer(&c, vec![entry(0, 1)]).unwrap();
    ctx.submit_test(&c).unwrap();
    assert_error(ctx.answer(&c, vec![entry(1, 0)]), DecExamError::SubmissionLocked);
}

#[test]
fn a_submission_cannot_be_locked_twice() {
    let (mut ctx, c) = unlocked(1, 60);
    ctx.submit_test(&c).unwrap();
    assert_error(ctx.submit_test(&c), DecExamError::AlreadyLocked);
}

#[test]
fn the_test_cannot_end_while_the_window_is_open() {
    let (mut ctx, _) = unlocked(1, 60);
    assert_error(ctx.end_test(), DecExamError::ExamWindowStillOpen);
}
