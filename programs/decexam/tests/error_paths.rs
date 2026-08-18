mod common;

use common::assert_error;
use decexam::errors::DecExamError;
use decexam::state::QuestionAnswerKey;
use solana_signer::Signer;

#[test]
fn register_student_rejects_non_authority() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let outsider = ctx.new_candidate();
    let res = ctx.register_student_as(&outsider, 1, "Alice", "11111-1111111-1");
    assert_error(res, DecExamError::UnauthorizedSigner);
}

#[test]
fn register_student_rejects_duplicate_roll_number() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let res = ctx.register_student(1, "Alice", "11111-1111111-1");
    assert!(res.is_ok());
    // Different CNIC, same roll number -- isolates the failure to the roll
    // number collision, not a CNIC collision.
    let res = ctx.register_student(1, "Bob", "22222-2222222-2");
    assert!(res.is_err(), "duplicate roll number should be rejected: {res:?}");
    // Original registration must be untouched.
    assert_eq!(ctx.registration(1).name, "Alice");
}

#[test]
fn register_student_rejects_duplicate_cnic() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let res = ctx.register_student(1, "Alice", "11111-1111111-1");
    assert!(res.is_ok());
    // Different roll number, same CNIC -- isolates the failure to the ID
    // collision, not a roll number collision.
    let res = ctx.register_student(2, "Alice Again", "11111-1111111-1");
    assert!(res.is_err(), "duplicate CNIC should be rejected: {res:?}");
    // The first registration must be untouched, and no second one exists.
    assert_eq!(ctx.registration(1).name, "Alice");
    assert!(ctx.svm.get_account(&ctx.roster_pda(2)).is_none());
}

#[test]
fn self_register_student_rejects_wrong_secret() {
    let mut ctx = common::new_session_with_secret(3, 2, 1, 60, 0, "classroom-42");
    let candidate = ctx.new_candidate();
    let res = ctx.self_register_student_as(&candidate, 1, "Alice", "11111-1111111-1", "wrong-secret");
    assert_error(res, DecExamError::InvalidRegistrationSecret);
}

#[test]
fn self_register_student_rejects_missing_secret() {
    let mut ctx = common::new_session_with_secret(3, 2, 1, 60, 0, "classroom-42");
    let candidate = ctx.new_candidate();
    let res = ctx.self_register_student_as(&candidate, 1, "Alice", "11111-1111111-1", "");
    assert_error(res, DecExamError::InvalidRegistrationSecret);
}

#[test]
fn register_student_rejects_after_test_ended() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    let res = ctx.register_student(1, "Alice", "11111-1111111-1");
    assert_error(res, DecExamError::RegistrationClosed);
}

#[test]
fn approve_unlock_rejects_unauthorized_signer() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let outsider = ctx.new_candidate();
    let res = ctx.approve_unlock_as(&outsider);
    assert_error(res, DecExamError::UnauthorizedSigner);
}

#[test]
fn approve_unlock_rejects_double_approval() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let res = ctx.approve(0);
    assert!(res.is_ok());
    let res = ctx.approve(0);
    assert_error(res, DecExamError::AlreadyApproved);
}

#[test]
fn unlock_session_rejects_before_threshold_met() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let res = ctx.approve(0); // only 1 of 2 required
    assert!(res.is_ok());
    let res = ctx.unlock();
    assert_error(res, DecExamError::UnlockConditionsNotMet);
}

#[test]
fn unlock_session_rejects_before_start_time() {
    let mut ctx = common::new_session(3, 2, 1, 60, /* start_offset */ 1_000);
    ctx.approve(0).unwrap();
    ctx.approve(1).unwrap();
    let res = ctx.unlock();
    assert_error(res, DecExamError::UnlockConditionsNotMet);
}

#[test]
fn unlock_session_rejects_double_unlock() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let res = ctx.unlock();
    assert_error(res, DecExamError::AlreadyUnlocked);
}

#[test]
fn submit_answer_rejects_before_unlock() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let candidate = ctx.new_candidate();
    let res = ctx.submit_answer(&candidate, 0, vec![1]);
    assert_error(res, DecExamError::SessionNotUnlocked);
}

#[test]
fn submit_answer_rejects_out_of_range_question_index() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    let res = ctx.submit_answer(&candidate, 1, vec![0]); // only question 0 exists
    assert_error(res, DecExamError::WrongQuestionIndex);
}

#[test]
fn submit_answer_rejects_answer_too_long() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    let res = ctx.submit_answer(&candidate, 0, vec![0u8; 25]); // MAX_ANSWER_BYTES = 24
    assert_error(res, DecExamError::AnswerTooLong);
}

#[test]
fn submit_answer_rejects_after_window_expires() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.warp_seconds(61);
    let candidate = ctx.new_candidate();
    let res = ctx.submit_answer(&candidate, 0, vec![1]);
    assert_error(res, DecExamError::ExamWindowClosed);
}

#[test]
fn submit_answer_rejects_after_lock() {
    let mut ctx = common::new_session(3, 2, 2, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.submit_test(&candidate).unwrap();
    let res = ctx.submit_answer(&candidate, 1, vec![0]);
    assert_error(res, DecExamError::SubmissionLocked);
}

#[test]
fn submit_test_rejects_double_lock() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_test(&candidate).unwrap();
    let res = ctx.submit_test(&candidate);
    assert_error(res, DecExamError::AlreadyLocked);
}

#[test]
fn end_test_rejects_before_unlock() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let res = ctx.end_test();
    assert_error(res, DecExamError::SessionNotUnlocked);
}

#[test]
fn end_test_rejects_before_window_elapsed() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let res = ctx.end_test();
    assert_error(res, DecExamError::ExamWindowStillOpen);
}

#[test]
fn reveal_answer_key_rejects_before_test_ended() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let res = ctx.reveal_key();
    assert_error(res, DecExamError::TestNotEnded);
}

#[test]
fn reveal_answer_key_rejects_non_authority() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    let impostor = ctx.new_candidate();
    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let res = ctx.reveal_key_chunk_as(&impostor, 0, table, salt);
    assert_error(res, DecExamError::UnauthorizedSigner);
}

#[test]
fn reveal_answer_key_rejects_wrong_table() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();

    let wrong_table = vec![QuestionAnswerKey {
        accepted: vec![vec![0u8]],
    }];
    let res = ctx.reveal_key_chunk(0, wrong_table, ctx.salt);
    assert_error(res, DecExamError::AnswerKeyMismatch);
}

#[test]
fn reveal_answer_key_rejects_wrong_start_index() {
    let mut ctx = common::new_session(3, 2, 2, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    // First chunk should start at 0, not 1.
    let res = ctx.reveal_key_chunk(1, table[0..1].to_vec(), salt);
    assert_error(res, DecExamError::InvalidChunk);
}

#[test]
fn reveal_answer_key_rejects_chunk_overflow() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let mut oversized = table.clone();
    oversized.push(table[0].clone()); // question_count is 1, this chunk has 2 entries
    let res = ctx.reveal_key_chunk(0, oversized, salt);
    assert_error(res, DecExamError::TooManyAnswerKeyEntries);
}

#[test]
fn score_submission_rejects_before_key_revealed() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();

    let res = ctx.score(&candidate.pubkey());
    assert_error(res, DecExamError::KeyNotRevealed);
}

#[test]
fn score_submission_rejects_double_scoring() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();
    ctx.reveal_key().unwrap();

    let res = ctx.score(&candidate.pubkey());
    assert!(res.is_ok());
    let res = ctx.score(&candidate.pubkey());
    assert_error(res, DecExamError::AlreadyScored);
}

#[test]
fn issue_certificate_rejects_before_scored() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();
    ctx.reveal_key().unwrap();
    // Never scored.
    let res = ctx.issue_certificate(&candidate.pubkey());
    assert_error(res, DecExamError::NotScored);
}

#[test]
fn issue_certificate_rejects_non_authority() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();
    ctx.reveal_key().unwrap();
    ctx.score(&candidate.pubkey()).unwrap();

    let impostor = ctx.new_candidate();
    let res = ctx.issue_certificate_as(&impostor, &candidate.pubkey());
    assert_error(res, DecExamError::UnauthorizedSigner);
}

#[test]
fn issue_certificate_rejects_double_issuance() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();
    ctx.reveal_key().unwrap();
    ctx.score(&candidate.pubkey()).unwrap();

    let res = ctx.issue_certificate(&candidate.pubkey());
    assert!(res.is_ok(), "first issuance should succeed: {res:?}");
    let res = ctx.issue_certificate(&candidate.pubkey());
    assert!(res.is_err(), "duplicate issuance should be rejected: {res:?}");
    // Original certificate must be untouched.
    assert_eq!(ctx.certificate(&candidate.pubkey()).score, 1);
}

#[test]
fn reveal_content_key_rejects_before_unlock() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let res = ctx.reveal_content_key();
    assert_error(res, DecExamError::ContentKeyNotUnlocked);
}

#[test]
fn reveal_content_key_rejects_wrong_key() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let authority = ctx.authority.insecure_clone();
    let res = ctx.reveal_content_key_as(&authority, [0u8; 32]);
    assert_error(res, DecExamError::ContentKeyMismatch);
}

#[test]
fn reveal_content_key_rejects_double_reveal() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let res = ctx.reveal_content_key();
    assert!(res.is_ok());
    let res = ctx.reveal_content_key();
    assert_error(res, DecExamError::ContentKeyAlreadyRevealed);
}

#[test]
fn reveal_content_key_rejects_non_authority() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let impostor = ctx.new_candidate();
    let content_key = ctx.content_key;
    let res = ctx.reveal_content_key_as(&impostor, content_key);
    assert_error(res, DecExamError::UnauthorizedSigner);
}

#[test]
fn approve_reveal_rejects_before_test_ended() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let res = ctx.approve_reveal(0);
    assert_error(res, DecExamError::TestNotEnded);
}

#[test]
fn approve_reveal_rejects_unauthorized_signer() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    let outsider = ctx.new_candidate();
    let res = ctx.approve_reveal_as(&outsider);
    assert_error(res, DecExamError::UnauthorizedSigner);
}

#[test]
fn approve_reveal_rejects_double_approval() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    let res = ctx.approve_reveal(0);
    assert!(res.is_ok());
    let res = ctx.approve_reveal(0);
    assert_error(res, DecExamError::AlreadyApproved);
}

#[test]
fn reveal_answer_key_rejects_without_reveal_approvals() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let authority = ctx.authority.insecure_clone();
    // No approve_reveal calls at all -- 0 of threshold 2.
    let res = ctx.reveal_key_chunk_no_approve_as(&authority, 0, table, salt);
    assert_error(res, DecExamError::RevealApprovalsNotMet);
}

#[test]
fn reveal_answer_key_rejects_partial_reveal_approvals() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();

    let res = ctx.approve_reveal(0); // only 1 of 2 required
    assert!(res.is_ok());

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let authority = ctx.authority.insecure_clone();
    let res = ctx.reveal_key_chunk_no_approve_as(&authority, 0, table, salt);
    assert_error(res, DecExamError::RevealApprovalsNotMet);
}

#[test]
fn initialize_rejects_invalid_threshold() {
    let res = common::try_new_session_with_invalid_params(
        /* threshold */ 0,
        /* question_count */ 1,
    );
    assert_error(res, DecExamError::InvalidThreshold);
}

#[test]
fn initialize_rejects_zero_questions() {
    let res = common::try_new_session_with_invalid_params(
        /* threshold */ 1,
        /* question_count */ 0,
    );
    assert_error(res, DecExamError::InvalidQuestionCount);
}
