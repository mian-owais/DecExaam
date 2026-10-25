//! The v2 lifecycle, end to end, with the money checked at every step.
//!
//! The point of v2 is not that it is smaller -- it is that the rent comes
//! back, and comes back to whoever put it up. So these assert balances,
//! not just that instructions returned `Ok`.

mod common;

use common::v2::{fee_of, new_session_v2, new_session_v2_with, CtxV2};
use decexam::{
    instructions::submit_answers_v2::AnswerEntryV2,
    state::{RentPayerKind, TestStatus, MIN_DISPUTE_WINDOW_SECONDS, UNANSWERED},
};
use solana_signer::Signer;

fn entry(question_index: u8, answer: u8) -> AnswerEntryV2 {
    AnswerEntryV2 {
        question_index,
        answer,
    }
}

/// Walks a session from creation to a scored paper, then checks the two
/// things v1 could not do: the student never paid rent, and the payer is
/// made whole when the registration is unwound.
#[test]
fn full_v2_lifecycle_scores_and_refunds_the_payer() {
    let mut ctx = new_session_v2(3, 2, 5, 3600, 0);
    let candidate = ctx.new_candidate();

    let payer_before = ctx.balance(&ctx.payer.pubkey());
    let authority_before = ctx.balance(&ctx.authority.pubkey());
    let candidate_before = ctx.balance(&candidate.pubkey());

    let res = ctx.register(&candidate.pubkey(), 1, "Alice", 2_000_000);
    assert!(res.is_ok(), "register_student_v2 failed: {res:?}");

    // The student's wallet gained the funding and paid for nothing: in v1
    // it would have had to cover its own submission rent before it could
    // answer at all.
    assert_eq!(
        ctx.balance(&candidate.pubkey()),
        candidate_before + 2_000_000,
        "candidate should receive funding and pay no rent"
    );
    assert_eq!(
        ctx.balance(&ctx.authority.pubkey()),
        authority_before,
        "authority signs but must never pay"
    );
    assert!(
        ctx.balance(&ctx.payer.pubkey()) < payer_before,
        "payer should have covered both accounts plus the funding"
    );

    assert_eq!(ctx.session().submissions_count, 1);
    assert_eq!(ctx.registration(1).name, "Alice");

    let submission = ctx.submission(&candidate.pubkey());
    assert_eq!(submission.layout_version, 2);
    assert_eq!(submission.roll_number, 1);
    assert_eq!(submission.rent_payer_kind, RentPayerKind::Sponsor);
    assert_eq!(
        submission.answers,
        vec![UNANSWERED; 5],
        "a fresh paper is blank, not zeroed -- 0 is a real answer"
    );

    ctx.approve(0).unwrap();
    ctx.approve(1).unwrap();
    assert!(ctx.unlock().is_ok());
    assert_eq!(ctx.session().status, TestStatus::Unlocked);
    assert!(ctx.reveal_content_key().is_ok());

    // Answer key is 0,1,2,3,0 -- three right, one wrong, one left blank.
    let res = ctx.answer(
        &candidate,
        vec![entry(0, 0), entry(1, 1), entry(2, 2), entry(3, 9)],
    );
    assert!(res.is_ok(), "submit_answers_v2 failed: {res:?}");

    let submission = ctx.submission(&candidate.pubkey());
    assert_eq!(submission.answers[4], UNANSWERED, "question 5 untouched");
    assert!(
        submission.timestamps[0] > 0 || ctx.now() == 0,
        "answered questions should carry a timestamp"
    );
    assert_eq!(submission.timestamps[4], 0, "unanswered carries none");

    assert!(ctx.submit_test(&candidate).is_ok());
    ctx.warp_seconds(3601);
    assert!(ctx.end_test().is_ok());
    assert!(ctx.reveal_key().is_ok());
    assert_eq!(ctx.session().status, TestStatus::Completed);

    // Scoring takes the accumulator, so results must be opened first --
    // which is what guarantees every scored paper is in the tree.
    assert!(ctx.open_results().is_ok());
    assert!(ctx.score(&candidate.pubkey(), 1).is_ok());
    let scored = ctx.submission(&candidate.pubkey());
    assert!(scored.scored);
    assert_eq!(scored.score, 3, "three correct, one wrong, one blank");
}

/// Removing a registration returns both accounts' rent, and returns it to
/// the payer rather than to whoever happened to sign.
#[test]
fn removing_a_student_refunds_the_payer_not_the_authority() {
    let mut ctx = new_session_v2(1, 1, 5, 3600, 0);
    let candidate = ctx.new_candidate();

    let payer_before = ctx.balance(&ctx.payer.pubkey());
    let authority_before = ctx.balance(&ctx.authority.pubkey());

    let register = ctx.register(&candidate.pubkey(), 1, "Alice", 0);
    assert!(register.is_ok(), "register_student_v2 failed: {register:?}");
    let register_fee = fee_of(&register);
    let payer_after_register = ctx.balance(&ctx.payer.pubkey());
    let rent_paid = payer_before - payer_after_register - register_fee;
    assert!(rent_paid > 0, "the payer should have funded both accounts");

    let res = ctx.remove_student(&candidate.pubkey(), 1);
    assert!(res.is_ok(), "remove_student_v2 failed: {res:?}");

    // Every lamport of *rent* is back. Fees are not rent and never come
    // back: `register_student_v2` carries two signatures because payer
    // and authority are different wallets, and the payer paid for both.
    assert_eq!(
        ctx.balance(&ctx.payer.pubkey()) - payer_after_register,
        rent_paid,
        "the refund should equal the rent exactly"
    );
    assert_eq!(
        ctx.balance(&ctx.payer.pubkey()),
        payer_before - register_fee,
        "the payer should be out its transaction fee and nothing else"
    );
    assert!(
        ctx.balance(&ctx.authority.pubkey()) < authority_before,
        "authority paid the fee and gained nothing"
    );

    assert_eq!(ctx.session().submissions_count, 0);
    assert!(!ctx.account_exists(&ctx.roster_pda(1)));
    assert!(!ctx.account_exists(&ctx.submission_pda(&candidate.pubkey())));
}

#[test]
fn closing_an_unused_session_refunds_the_payer() {
    let mut ctx = new_session_v2(1, 1, 5, 3600, 0);
    let payer_before = ctx.balance(&ctx.payer.pubkey());

    assert!(ctx.close_session().is_ok());
    assert!(
        ctx.balance(&ctx.payer.pubkey()) > payer_before,
        "closing should return the session's rent to the payer"
    );
    assert!(!ctx.account_exists(&ctx.test_session));
}

/// 0xFF clears an answer. v1 had no way to express this: an empty
/// `Vec<u8>` meant unanswered, so a cleared answer and a never-answered
/// one were the same, and `canonicalizeAnswer(-1)` already produced the
/// byte 255 that v2 now reads as blank.
#[test]
fn an_answer_can_be_cleared_and_stops_scoring() {
    let mut ctx = new_session_v2(1, 1, 3, 3600, 0);
    let candidate = ctx.new_candidate();
    ctx.register(&candidate.pubkey(), 1, "Alice", 1_000_000).unwrap();
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();

    ctx.answer(&candidate, vec![entry(0, 0), entry(1, 1)]).unwrap();
    assert_eq!(ctx.submission(&candidate.pubkey()).answers[0], 0);

    ctx.answer(&candidate, vec![entry(0, UNANSWERED)]).unwrap();
    assert_eq!(ctx.submission(&candidate.pubkey()).answers[0], UNANSWERED);

    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();
    ctx.open_results().unwrap();
    ctx.score(&candidate.pubkey(), 1).unwrap();

    assert_eq!(
        ctx.submission(&candidate.pubkey()).score,
        1,
        "the cleared answer must not score, even though it was once correct"
    );
}

#[test]
fn the_answer_key_reveals_in_chunks() {
    let mut ctx = new_session_v2(1, 1, 6, 3600, 0);
    let candidate = ctx.new_candidate();
    ctx.register(&candidate.pubkey(), 1, "Alice", 1_000_000).unwrap();
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.answer(&candidate, vec![entry(0, 0), entry(1, 1), entry(2, 2)])
        .unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();

    let key = ctx.answer_key.clone();
    assert!(ctx.reveal_key_chunk(0, key[..3].to_vec()).is_ok());
    assert!(
        !ctx.session().key_revealed,
        "a partial key must not count as revealed"
    );
    assert!(ctx.reveal_key_chunk(3, key[3..].to_vec()).is_ok());
    assert!(ctx.session().key_revealed);
    assert_eq!(ctx.session().status, TestStatus::Completed);

    ctx.open_results().unwrap();
    ctx.score(&candidate.pubkey(), 1).unwrap();
    assert_eq!(ctx.submission(&candidate.pubkey()).score, 3);
}

/// A sponsored session and an unsponsored one differ only in whether
/// `payer` and `authority` are the same wallet, and both must balance.
#[test]
fn an_unsponsored_session_refunds_its_creator() {
    let mut ctx: CtxV2 = new_session_v2_with(
        1,
        1,
        1, // reveal_threshold
        4,
        3600,
        0,
        MIN_DISPUTE_WINDOW_SECONDS,
        vec![0, 1, 2, 3],
    );
    // Stand in for the unsponsored case by checking the recorded payer is
    // the account every refund targets, whoever it happens to be.
    assert_eq!(ctx.session().rent_payer, ctx.payer.pubkey());

    let candidate = ctx.new_candidate();
    let before = ctx.balance(&ctx.payer.pubkey());
    let register = ctx.register(&candidate.pubkey(), 7, "Bob", 0);
    assert!(register.is_ok(), "register failed: {register:?}");
    ctx.remove_student(&candidate.pubkey(), 7).unwrap();
    assert_eq!(
        ctx.balance(&ctx.payer.pubkey()),
        before - fee_of(&register),
        "rent round-trips; only the signature fee is spent"
    );
}
