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
fn fund_vault_rejects_unauthorized_signer() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let outsider = ctx.new_candidate();
    let res = ctx.fund_vault_as(&outsider, 1_000_000);
    assert_error(res, DecExamError::UnauthorizedSigner);
}

#[test]
fn withdraw_vault_surplus_rejects_unauthorized_signer() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.fund_vault(1_000_000).unwrap();
    let outsider = ctx.new_candidate();
    let res = ctx.withdraw_vault_surplus_as(&outsider);
    assert_error(res, DecExamError::UnauthorizedSigner);
    // Nothing should have moved.
    assert_eq!(ctx.vault_balance(), 1_000_000);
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
    let candidate = ctx.registered_candidate();
    let res = ctx.submit_answer(&candidate, 0, vec![1]);
    assert_error(res, DecExamError::SessionNotUnlocked);
}

#[test]
fn submit_answer_rejects_when_vault_underfunded() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
    // registered_candidate() auto-tops-up the vault; drain it back out via
    // the already-tested withdraw instruction so this test starts from a
    // genuinely empty vault rather than duplicating registration logic.
    ctx.withdraw_vault_surplus().unwrap();
    assert_eq!(ctx.vault_balance(), 0);

    let res = ctx.submit_answer(&candidate, 0, vec![1]);
    assert_error(res, DecExamError::VaultUnderfunded);
}

#[test]
fn submit_answer_rejects_out_of_range_question_index() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
    let res = ctx.submit_answer(&candidate, 1, vec![0]); // only question 0 exists
    assert_error(res, DecExamError::WrongQuestionIndex);
}

#[test]
fn submit_answer_rejects_answer_too_long() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
    let res = ctx.submit_answer(&candidate, 0, vec![0u8; 25]); // MAX_ANSWER_BYTES = 24
    assert_error(res, DecExamError::AnswerTooLong);
}

#[test]
fn submit_answer_rejects_after_window_expires() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.warp_seconds(61);
    let candidate = ctx.registered_candidate();
    let res = ctx.submit_answer(&candidate, 0, vec![1]);
    assert_error(res, DecExamError::ExamWindowClosed);
}

#[test]
fn submit_answer_rejects_after_lock() {
    let mut ctx = common::new_session(3, 2, 2, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.submit_test(&candidate).unwrap();
    let res = ctx.submit_answer(&candidate, 1, vec![0]);
    assert_error(res, DecExamError::SubmissionLocked);
}

#[test]
fn submit_test_rejects_double_lock() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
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

/// The impersonation case this whole binding exists to close: before
/// `StudentRegistration.candidate` existed, a candidate keypair was
/// `sha256(test_session || roll_number)`, so anyone who guessed a roll
/// number could reconstruct that student's key and answer as them. Now the
/// attacker's own key does not match the roster entry they point at.
#[test]
fn submit_answer_rejects_another_students_registration() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let victim = ctx.registered_candidate();
    let attacker = ctx.new_candidate();

    let victims_registration = ctx.registration_pda_for(&victim.pubkey());
    let res = ctx.submit_answer_with_registration(&attacker, victims_registration, 0, vec![1]);
    assert_error(res, DecExamError::CandidateNotRegistered);
}

#[test]
fn submit_test_rejects_another_students_registration() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let victim = ctx.registered_candidate();
    let attacker = ctx.new_candidate();

    let victims_registration = ctx.registration_pda_for(&victim.pubkey());
    let res = ctx.submit_test_with_registration(&attacker, victims_registration);
    assert_error(res, DecExamError::CandidateNotRegistered);
}

/// A registration is only valid for the session it was created under, so a
/// roster entry borrowed from another exam cannot authorize a submission
/// here even when the signer genuinely owns it.
#[test]
fn submit_answer_rejects_registration_from_another_session() {
    let mut other = common::new_session(3, 2, 1, 60, 0);
    let candidate = other.registered_candidate();
    let foreign_registration = other.registration_pda_for(&candidate.pubkey());

    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    // Fund the same key in this session's SVM so the failure is the
    // constraint, not an unfunded fee payer.
    ctx.svm.airdrop(&candidate.pubkey(), 10_000_000_000).unwrap();

    let res = ctx.submit_answer_with_registration(&candidate, foreign_registration, 0, vec![1]);
    // The foreign roster PDA does not exist in this SVM at all, so Anchor
    // rejects it before any has_one runs -- the point being that a
    // submission cannot be authorized by a registration this session does
    // not itself contain.
    assert!(res.is_err(), "foreign-session registration should not authorize a submission");
}

/// The inverse of what `happy_path` used to assert. That test was named
/// `reveal_answer_key_succeeds_without_reveal_approvals` and commented "No
/// approve_reveal calls at all", but it drove `reveal_key()`, whose helper
/// silently casts threshold approvals first -- so it never exercised the
/// zero-approval path it claimed to. This one uses the no-approve driver.
#[test]
fn reveal_answer_key_rejects_without_reveal_approvals() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    assert!(ctx.session().reveal_approvals.is_empty());

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let authority = ctx.authority.insecure_clone();
    let res = ctx.reveal_key_chunk_no_approve_as(&authority, 0, table, salt);
    assert_error(res, DecExamError::RevealApprovalsNotMet);
}

#[test]
fn reveal_answer_key_rejects_below_threshold_approvals() {
    // threshold is 2; approve with only one signer.
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    ctx.approve_reveal(0).unwrap();
    assert_eq!(ctx.session().reveal_approvals.len(), 1);

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let authority = ctx.authority.insecure_clone();
    let res = ctx.reveal_key_chunk_no_approve_as(&authority, 0, table, salt);
    assert_error(res, DecExamError::RevealApprovalsNotMet);
}

#[test]
fn mark_reveal_missed_rejects_before_deadline() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    // Ended, but the reveal window has not elapsed.
    let res = ctx.mark_reveal_missed();
    assert_error(res, DecExamError::RevealDeadlineNotPassed);
}

#[test]
fn mark_reveal_missed_rejects_before_test_ended() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.warp_past_reveal_deadline();
    // Deadline has passed in wall-clock terms, but end_test was never
    // called, so the session is still Unlocked.
    let res = ctx.mark_reveal_missed();
    assert_error(res, DecExamError::TestNotEnded);
}

#[test]
fn mark_reveal_missed_rejects_once_key_revealed() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    ctx.end_test_after_window();
    ctx.reveal_key().unwrap();
    ctx.warp_past_reveal_deadline();

    // A completed reveal moves the session to Completed, so the status
    // guard is what rejects this -- there is no separate key_revealed
    // check to trip.
    let res = ctx.mark_reveal_missed();
    assert_error(res, DecExamError::TestNotEnded);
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
    let candidate = ctx.registered_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();

    let res = ctx.score(&candidate.pubkey());
    assert_error(res, DecExamError::KeyNotRevealed);
}

#[test]
fn score_submission_rejects_double_scoring() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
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
    let candidate = ctx.registered_candidate();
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
    let candidate = ctx.registered_candidate();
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
    let candidate = ctx.registered_candidate();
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

// The reveal threshold's rejection cases live above
// (reveal_answer_key_rejects_without_reveal_approvals and
// _rejects_below_threshold_approvals); the matching success case is
// happy_path.rs::reveal_answer_key_succeeds_at_exactly_threshold_approvals.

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
