mod common;

use decexam::state::{QuestionAnswerKey, TestStatus, MAX_QUESTIONS};
use solana_keypair::Keypair;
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
    let candidate = ctx.registered_candidate();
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

    let candidate = ctx.registered_candidate();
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

    let candidate = ctx.registered_candidate();
    // registered_candidate()'s default vault top-up is sized for these
    // tests' usual tiny question counts, not MAX_QUESTIONS's own
    // CandidateSubmission rent -- top up further so the vault can afford
    // to create this specific candidate's (much larger) submission.
    ctx.fund_vault(30_000_000).unwrap();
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

/// Registering students allots each a unique roll number; duplicate roll
/// numbers are rejected outright since the registration is PDA-seeded on
/// the roll number itself.
#[test]
fn student_registration_allots_unique_roll_numbers() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);

    let res = ctx.register_student(1, "Alice", "11111-1111111-1");
    assert!(res.is_ok(), "register_student(1) failed: {res:?}");
    let res = ctx.register_student(2, "Bob", "22222-2222222-2");
    assert!(res.is_ok(), "register_student(2) failed: {res:?}");

    assert_eq!(ctx.registration(1).name, "Alice");
    assert_eq!(ctx.registration(1).roll_number, 1);
    assert_eq!(ctx.registration(2).name, "Bob");

    // Registration still works after unlock, up until the test ends.
    ctx.unlock_fully();
    let res = ctx.register_student(3, "Carol", "33333-3333333-3");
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
    let res = ctx.register_student_as_with_funding(&authority, 1, "Alice", "11111-1111111-1", candidate, fund_lamports);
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
    // Deliberately unregistered: self-registration is the thing under test.
    let candidate = ctx.new_candidate();
    let res = ctx.self_register_student_as(&candidate, 1, "Alice", "11111-1111111-1");
    assert!(res.is_ok(), "self_register_student failed: {res:?}");
    assert_eq!(ctx.registration(1).name, "Alice");
    // The self-registering signer is the identity bound to the roll number.
    assert_eq!(
        ctx.registration(1).candidate,
        candidate.pubkey(),
        "self-registration must bind the signer as the candidate"
    );
}

#[test]
fn fund_vault_increases_balance() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    assert_eq!(ctx.vault_balance(), 0);
    ctx.fund_vault(1_000_000).unwrap();
    assert_eq!(ctx.vault_balance(), 1_000_000);
    // Callable more than once -- each call adds, it doesn't replace.
    ctx.fund_vault(500_000).unwrap();
    assert_eq!(ctx.vault_balance(), 1_500_000);
}

#[test]
fn withdraw_vault_surplus_drains_to_authority() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.fund_vault(2_000_000).unwrap();
    let authority_before = ctx.balance(&ctx.authority.pubkey());

    ctx.withdraw_vault_surplus().unwrap();

    assert_eq!(ctx.vault_balance(), 0, "vault should be fully drained, not partially");
    let authority_after = ctx.balance(&ctx.authority.pubkey());
    // Received the 2,000,000 minus this withdrawal's own tx fee.
    assert!(
        authority_after > authority_before,
        "authority balance should have increased: before={authority_before} after={authority_after}"
    );
}

/// THE test that failed against both earlier vault designs -- see
/// vault.rs's `load_or_init_submission` doc comment for why. A candidate
/// funded with only enough to exist as a wallet (safely above Solana's
/// own bare-account rent-exempt floor, ~890,880 lamports, but nowhere
/// near what `CandidateSubmission`'s own rent costs) can still submit,
/// because the vault -- not the candidate -- pays to create that account.
#[test]
fn submit_answer_succeeds_with_underfunded_candidate_when_vault_covers_rent() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.fund_vault(10_000_000).unwrap();
    ctx.unlock_fully();

    // Bypass registered_candidate()'s own funding so this candidate has
    // exactly the small amount under test, not the helper's generous
    // default -- register directly with a deliberately tiny fund_lamports.
    let candidate = Keypair::new();
    let authority = ctx.authority.insecure_clone();
    let underfunded_amount = 1_000_000; // above the bare-account floor, well below real rent
    ctx.register_student_as_with_funding(&authority, 1, "Underfunded Candidate", "cnic-uf", candidate.pubkey(), underfunded_amount)
        .unwrap();
    ctx.candidate_rolls.insert(candidate.pubkey(), 1);

    let before = ctx.balance(&candidate.pubkey());
    assert_eq!(before, underfunded_amount);
    let vault_before = ctx.vault_balance();

    let res = ctx.submit_answer(&candidate, 0, vec![1]);
    assert!(res.is_ok(), "vault-funded submission should succeed despite tiny candidate balance: {res:?}");

    let after = ctx.balance(&candidate.pubkey());
    assert!(before - after < 20_000, "candidate should only have paid a transaction fee, not rent: paid={}", before - after);
    assert!(ctx.vault_balance() < vault_before, "the vault, not the candidate, should have paid the rent");
}

/// Same proof via `submit_test`'s own first-call creation path (an
/// all-blank lock-in without ever calling `submit_answer`).
#[test]
fn submit_test_succeeds_with_underfunded_candidate_when_vault_covers_rent() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.fund_vault(10_000_000).unwrap();
    ctx.unlock_fully();

    let candidate = Keypair::new();
    let authority = ctx.authority.insecure_clone();
    ctx.register_student_as_with_funding(&authority, 1, "Underfunded Candidate 2", "cnic-uf2", candidate.pubkey(), 1_000_000)
        .unwrap();
    ctx.candidate_rolls.insert(candidate.pubkey(), 1);

    let vault_before = ctx.vault_balance();
    let res = ctx.submit_test(&candidate);
    assert!(res.is_ok(), "vault-funded submit_test should succeed despite tiny candidate balance: {res:?}");
    assert!(ctx.vault_balance() < vault_before);
}

/// A candidate's *second* `submit_answer` doesn't touch the vault at all
/// -- the account already exists, so `load_or_init_submission` takes the
/// plain-deserialize branch, not the create-and-fund one.
#[test]
fn second_submit_answer_does_not_touch_vault() {
    let mut ctx = common::new_session(3, 2, 2, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();

    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    let vault_after_first = ctx.vault_balance();

    ctx.submit_answer(&candidate, 1, vec![1]).unwrap();
    assert_eq!(ctx.vault_balance(), vault_after_first, "second submission must not touch the vault");
}

/// The authority-driven path must bind the same pubkey it funds -- if these
/// diverged, the creator would pay to set up a student who then could not
/// answer.
#[test]
fn register_student_binds_the_funded_candidate() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    let candidate = Keypair::new();
    let authority = ctx.authority.insecure_clone();
    let res = ctx.register_student_as_with_funding(
        &authority,
        7,
        "Bob",
        "22222-2222222-2",
        candidate.pubkey(),
        1_000_000,
    );
    assert!(res.is_ok(), "register_student failed: {res:?}");
    assert_eq!(ctx.registration(7).candidate, candidate.pubkey());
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
fn reveal_answer_key_succeeds_at_exactly_threshold_approvals() {
    // threshold 2 of 3 signers: approve with exactly two, not all three,
    // so this pins "threshold is enough" rather than "unanimity is
    // required" -- the same distinction unlock_needs_only_threshold_not_all_signers
    // draws for the unlock side.
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();

    ctx.approve_reveal(0).unwrap();
    ctx.approve_reveal(1).unwrap();
    assert_eq!(ctx.session().reveal_approvals.len(), 2);

    let table = ctx.answer_key_table.clone();
    let salt = ctx.salt;
    let authority = ctx.authority.insecure_clone();
    let res = ctx.reveal_key_chunk_no_approve_as(&authority, 0, table, salt);
    assert!(res.is_ok(), "reveal at exactly threshold failed: {res:?}");
    assert!(ctx.session().key_revealed);
}

/// A late reveal is still accepted after the deadline has been recorded --
/// the `RevealMissed` event is the permanent record, and refusing the key
/// afterwards would strand every candidate unscored to punish one late
/// authority. See `mark_reveal_missed.rs`.
#[test]
fn late_reveal_succeeds_after_reveal_missed() {
    let mut ctx = common::new_session(3, 2, 1, 60, 0);
    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
    ctx.submit_answer(&candidate, 0, vec![1]).unwrap();
    ctx.end_test_after_window();

    ctx.warp_past_reveal_deadline();
    ctx.mark_reveal_missed().unwrap();
    assert_eq!(ctx.session().status, TestStatus::RevealMissed);

    // Approvals must still be castable from RevealMissed, or the late
    // reveal this test asserts would be unreachable.
    let res = ctx.reveal_key();
    assert!(res.is_ok(), "late reveal after RevealMissed failed: {res:?}");
    assert!(ctx.session().key_revealed);
    assert_eq!(ctx.session().status, TestStatus::Completed);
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
    let candidate = ctx.registered_candidate();
    let res = ctx.submit_answer(&candidate, 0, b"color".to_vec());
    assert!(res.is_ok());

    ctx.end_test_after_window();
    let res = ctx.reveal_key();
    assert!(res.is_ok(), "reveal_answer_key failed: {res:?}");

    let res = ctx.score(&candidate.pubkey());
    assert!(res.is_ok());
    assert_eq!(ctx.submission(&candidate.pubkey()).score, 1);
}
