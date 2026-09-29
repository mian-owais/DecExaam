mod common;

use decexam::errors::DecExamError;
use decexam::instructions::submit_answers::AnswerEntry;
use decexam::state::{QuestionAnswerKey, TestStatus, MAX_QUESTIONS};
use solana_signer::Signer;

/// Drives a full exam lifecycle end-to-end: multi-sig unlock, a candidate
/// answering questions out of order (and changing one answer) to prove
/// free navigation, an early `submit_test` lock, the permissionless
/// time-gated `end_test`, revealing the answer key against its on-chain
/// commitment, and scoring.
#[test]
fn full_exam_lifecycle_scores_correctly() {
    let mut ctx = common::new_session(
        /* num_signers */ 3,
        /* threshold */ 2,
        /* question_count */ 3,
        /* duration_seconds */ 60,
        /* start_offset */ 0,
    );

    let session = ctx.session();
    assert_eq!(session.status, TestStatus::Created);
    assert_eq!(session.question_count, 3);
    assert!(!session.is_unlocked);

    // --- multi-sig unlock ---
    ctx.unlock_fully();
    let session = ctx.session();
    assert!(session.is_unlocked);
    assert_eq!(session.status, TestStatus::Unlocked);

    // --- candidate answers out of order, then changes one answer ---
    let candidate = ctx.new_candidate();
    // answer_key_table: q0 accepts [1] or [9], q1 accepts [0], q2 accepts [3].
    let res = ctx.submit_answer(&candidate, 2, vec![3]); // correct
    assert!(res.is_ok(), "submit_answer(2) failed: {res:?}");
    let res = ctx.submit_answer(&candidate, 0, vec![1]); // correct (primary variant)
    assert!(res.is_ok(), "submit_answer(0) failed: {res:?}");
    let res = ctx.submit_answer(&candidate, 1, vec![5]); // wrong, will be changed
    assert!(res.is_ok(), "submit_answer(1) failed: {res:?}");
    let res = ctx.submit_answer(&candidate, 1, vec![9]); // still wrong -- proves upsert
    assert!(res.is_ok(), "changing submit_answer(1) failed: {res:?}");

    let submission = ctx.submission(&candidate.pubkey());
    assert_eq!(submission.answers, vec![vec![1u8], vec![9u8], vec![3u8]]);
    assert!(!submission.locked);
    assert!(!submission.scored);

    // --- candidate locks early, well before the window elapses ---
    let res = ctx.submit_test(&candidate);
    assert!(res.is_ok(), "submit_test failed: {res:?}");
    assert!(ctx.submission(&candidate.pubkey()).locked);

    // --- end test (permissionless, time-gated) ---
    ctx.end_test_after_window();
    assert_eq!(ctx.session().status, TestStatus::Ended);

    // --- reveal answer key against the commitment made at init time ---
    let res = ctx.reveal_key();
    assert!(res.is_ok(), "reveal_answer_key failed: {res:?}");
    let session = ctx.session();
    assert!(session.key_revealed);
    assert_eq!(session.status, TestStatus::Completed);
    // The salt is persisted on reveal so anyone can independently
    // recompute and verify the commitment afterward.
    assert_eq!(session.salt, ctx.salt);

    // --- score the submission ---
    let res = ctx.score(&candidate.pubkey());
    assert!(res.is_ok(), "score_submission failed: {res:?}");
    let submission = ctx.submission(&candidate.pubkey());
    assert!(submission.scored);
    assert_eq!(submission.score, 2, "expected 2 correct answers out of 3");

    // --- authority issues a certificate for the scored candidate ---
    let res = ctx.issue_certificate(&candidate.pubkey());
    assert!(res.is_ok(), "issue_certificate failed: {res:?}");
    let certificate = ctx.certificate(&candidate.pubkey());
    assert_eq!(certificate.test_session, ctx.test_session);
    assert_eq!(certificate.candidate, candidate.pubkey());
    assert_eq!(certificate.score, 2);
    assert_eq!(certificate.question_count, 3);
    assert!(certificate.issued_at > 0);
}

/// A signer who never approves shouldn't prevent unlock once enough other
/// signers hit the threshold, and unlock_session is callable by anyone.
#[test]
fn unlock_needs_only_threshold_not_all_signers() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);

    let res = ctx.approve(0);
    assert!(res.is_ok());
    let res = ctx.approve(1);
    assert!(res.is_ok());
    // signer index 2 never approves.

    let res = ctx.unlock();
    assert!(res.is_ok(), "unlock should succeed with 2-of-3: {res:?}");
    assert!(ctx.session().is_unlocked);
}

/// Reveal doesn't have to happen in one call -- a large/text-heavy answer
/// key can be published across multiple chunks, only becoming `Completed`
/// (and scorable) once the full table is in and matches the commitment.
#[test]
fn multi_chunk_reveal_scores_correctly() {
    let mut ctx = common::new_session(3, 2, 4, 60, 0);
    ctx.unlock_fully();

    let candidate = ctx.new_candidate();
    for q in 0..4u8 {
        let res = ctx.submit_answer(&candidate, q, ctx.answer_key_table[q as usize].accepted[0].clone());
        assert!(res.is_ok(), "submit_answer({q}) failed: {res:?}");
    }

    ctx.end_test_after_window();

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;

    // First chunk: questions 0..2.
    let res = ctx.reveal_key_chunk(0, table[0..2].to_vec(), salt);
    assert!(res.is_ok(), "first reveal chunk failed: {res:?}");
    assert_eq!(ctx.session().revealed_answer_key.len(), 2);
    assert!(!ctx.session().key_revealed, "shouldn't be complete after 1 of 2 chunks");

    // Second chunk: questions 2..4 -- completes and verifies the table.
    let res = ctx.reveal_key_chunk(2, table[2..4].to_vec(), salt);
    assert!(res.is_ok(), "second reveal chunk failed: {res:?}");
    assert!(ctx.session().key_revealed);
    assert_eq!(ctx.session().status, TestStatus::Completed);

    let res = ctx.score(&candidate.pubkey());
    assert!(res.is_ok(), "score_submission failed: {res:?}");
    assert_eq!(ctx.submission(&candidate.pubkey()).score, 4);
}

/// Exercises a full exam at `MAX_QUESTIONS` scale end to end -- not just
/// that the account sizes fit (verified separately, at the true worst
/// case, in `tests/account_size_limits.rs`), but that the two steps whose
/// *compute* cost scales with question count actually run within budget:
/// the final reveal chunk's whole-table commitment re-hash, and
/// `score_submission`'s per-answer scan. Chunks the reveal at 10
/// questions/call, matching the frontend's actual `REVEAL_CHUNK_SIZE` in
/// SessionDashboard.tsx, rather than revealing everything in one
/// artificially large call. Reads `MAX_QUESTIONS` itself rather than a
/// hardcoded number, so this keeps exercising the real ceiling whenever it
/// changes.
#[test]
fn large_exam_at_max_questions_reveals_and_scores_correctly() {
    let question_count = MAX_QUESTIONS as u8;
    let chunk_size = 10u8;

    let mut ctx = common::new_session(3, 2, question_count, 60, 0);
    ctx.unlock_fully();

    let candidate = ctx.new_candidate();
    for q in 0..question_count {
        let res = ctx.submit_answer(&candidate, q, ctx.answer_key_table[q as usize].accepted[0].clone());
        assert!(res.is_ok(), "submit_answer({q}) failed: {res:?}");
    }

    ctx.end_test_after_window();

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let mut start = 0u8;
    while start < question_count {
        let end = (start + chunk_size).min(question_count);
        let res = ctx.reveal_key_chunk(start, table[start as usize..end as usize].to_vec(), salt);
        assert!(res.is_ok(), "reveal chunk starting at {start} failed: {res:?}");
        start = end;
    }
    assert!(ctx.session().key_revealed);
    assert_eq!(ctx.session().status, TestStatus::Completed);

    let res = ctx.score(&candidate.pubkey());
    assert!(res.is_ok(), "score_submission failed: {res:?}");
    assert_eq!(ctx.submission(&candidate.pubkey()).score, question_count as u16);
}

/// The whole point of batching: a full-length paper in ONE instruction,
/// scoring identically to the same answers sent one at a time above.
#[test]
fn full_paper_submitted_in_one_batch_scores_correctly() {
    let question_count = MAX_QUESTIONS as u8;

    let mut ctx = common::new_session(3, 2, question_count, 60, 0);
    ctx.unlock_fully();

    let candidate = ctx.new_candidate();
    let entries: Vec<AnswerEntry> = (0..question_count)
        .map(|q| AnswerEntry {
            question_index: q,
            answer: ctx.answer_key_table[q as usize].accepted[0].clone(),
        })
        .collect();
    let res = ctx.submit_answers(&candidate, entries);
    assert!(res.is_ok(), "batched submit_answers failed: {res:?}");

    // Every slot written, not just the last -- a loop that overwrote one
    // index would still leave a well-formed account.
    let submission = ctx.submission(&candidate.pubkey());
    for q in 0..question_count as usize {
        assert_eq!(
            submission.answers[q], ctx.answer_key_table[q].accepted[0],
            "answer {q} not written by the batch"
        );
    }

    ctx.end_test_after_window();
    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let mut start = 0u8;
    while start < question_count {
        let end = (start + 10).min(question_count);
        let res = ctx.reveal_key_chunk(start, table[start as usize..end as usize].to_vec(), salt);
        assert!(res.is_ok(), "reveal chunk starting at {start} failed: {res:?}");
        start = end;
    }

    let res = ctx.score(&candidate.pubkey());
    assert!(res.is_ok(), "score_submission failed: {res:?}");
    assert_eq!(ctx.submission(&candidate.pubkey()).score, question_count as u16);
}

/// A batch is all-or-nothing. One bad entry must reject the whole call and
/// leave the submission exactly as it was -- a half-applied paper would be
/// worse than a refused one, since nothing downstream could tell them
/// apart.
#[test]
fn batch_with_one_bad_entry_writes_nothing() {
    let mut ctx = common::new_session(3, 2, 3, 60, 0);
    ctx.unlock_fully();

    let candidate = ctx.new_candidate();
    // Land a known-good answer first, so "unchanged" is something stronger
    // than "still empty".
    let res = ctx.submit_answer(&candidate, 0, vec![7]);
    assert!(res.is_ok(), "seed answer failed: {res:?}");

    // Valid, valid, then out of range for a 3-question session.
    let res = ctx.submit_answers(
        &candidate,
        vec![
            AnswerEntry { question_index: 1, answer: vec![1] },
            AnswerEntry { question_index: 2, answer: vec![2] },
            AnswerEntry { question_index: 9, answer: vec![3] },
        ],
    );
    common::assert_error(res, DecExamError::WrongQuestionIndex);

    let submission = ctx.submission(&candidate.pubkey());
    assert_eq!(submission.answers[0], vec![7], "seeded answer was disturbed");
    assert!(submission.answers[1].is_empty(), "entry 1 leaked from a rejected batch");
    assert!(submission.answers[2].is_empty(), "entry 2 leaked from a rejected batch");
}

/// Registering students allots each a unique roll number; duplicate roll
/// numbers are rejected outright since the registration is PDA-seeded on
/// the roll number itself.
#[test]
fn student_registration_allots_unique_roll_numbers() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);

    let res = ctx.register_student(1, "Alice");
    assert!(res.is_ok(), "register_student(1) failed: {res:?}");
    let res = ctx.register_student(2, "Bob");
    assert!(res.is_ok(), "register_student(2) failed: {res:?}");

    assert_eq!(ctx.registration(1).name, "Alice");
    assert_eq!(ctx.registration(1).roll_number, 1);
    assert_eq!(ctx.registration(2).name, "Bob");

    // Registration still works after unlock, up until the test ends.
    ctx.unlock_fully();
    let res = ctx.register_student(3, "Carol");
    assert!(res.is_ok(), "register_student(3) after unlock failed: {res:?}");
}

/// `register_student`'s funding CPI: the candidate pubkey's balance
/// increases by exactly `fund_lamports`, straight from the authority --
/// folding what the frontend used to send as a second, separate transfer
/// instruction into this same one (see fundingConfig.ts/RegisterStudents.tsx).
#[test]
fn register_student_funds_candidate_in_the_same_instruction() {
    use solana_keypair::Keypair;

    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let candidate = Keypair::new().pubkey();
    let fund_lamports = 12_500_000; // 0.0125 SOL, matching STUDENT_FUND_LAMPORTS

    assert_eq!(ctx.svm.get_balance(&candidate), None, "test setup: candidate should start with no account at all");

    let authority = ctx.authority.insecure_clone();
    let res = ctx.register_student_as_with_funding(&authority, 1, "Alice", candidate, fund_lamports);
    assert!(res.is_ok(), "register_student with funding failed: {res:?}");

    assert_eq!(
        ctx.svm.get_balance(&candidate),
        Some(fund_lamports),
        "candidate should be funded with exactly fund_lamports"
    );
    assert_eq!(ctx.registration(1).name, "Alice", "registration itself should still succeed alongside funding");
}

#[test]
fn self_register_student_succeeds() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let candidate = ctx.new_candidate();
    let res = ctx.self_register_student_as(&candidate, 1, "Alice");
    assert!(res.is_ok(), "self_register_student failed: {res:?}");
    assert_eq!(ctx.registration(1).name, "Alice");
}

/// The question-paper content key can only be revealed once the session is
/// unlocked, and once revealed matches the key the session was created
/// with (proving the commit-reveal round-trips correctly).
#[test]
fn content_key_reveals_after_unlock() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    assert!(!ctx.session().content_key_revealed);

    ctx.unlock_fully();
    let res = ctx.reveal_content_key();
    assert!(res.is_ok(), "reveal_content_key failed: {res:?}");

    let session = ctx.session();
    assert!(session.content_key_revealed);
    assert_eq!(session.questions_decryption_key, ctx.content_key);
}

/// Multi-sig only ever gates `unlock_session` -- every other action,
/// including `reveal_answer_key`, is the sole session authority's call and
/// needs no `reveal_approvals` at all.
#[test]
fn reveal_answer_key_succeeds_without_reveal_approvals() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();

    // No approve_reveal calls at all.
    let res = ctx.reveal_key();
    assert!(res.is_ok(), "reveal_answer_key failed with zero reveal approvals: {res:?}");
    assert!(ctx.session().key_revealed);
}

/// Sanity check that `QuestionAnswerKey` accepts multiple variants and both
/// score as correct -- exercises the "fill-in-blank accepts several
/// spellings" case explicitly.
#[test]
fn either_accepted_variant_scores_correct() {
    let table = vec![QuestionAnswerKey {
        accepted: vec![b"colour".to_vec(), b"color".to_vec()],
    }];
    let mut ctx = common::new_session_with_answer_key(3, 2, 1, 60, 0, table);

    ctx.unlock_fully();
    let candidate = ctx.new_candidate();
    let res = ctx.submit_answer(&candidate, 0, b"color".to_vec());
    assert!(res.is_ok());

    ctx.end_test_after_window();
    let res = ctx.reveal_key();
    assert!(res.is_ok(), "reveal_answer_key failed: {res:?}");

    let res = ctx.score(&candidate.pubkey());
    assert!(res.is_ok());
    assert_eq!(ctx.submission(&candidate.pubkey()).score, 1);
}
