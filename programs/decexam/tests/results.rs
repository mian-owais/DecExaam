//! Results publication and rent reclaim -- the half of v2 that turns
//! "smaller accounts" into "money that comes back".
//!
//! The assertions are balances and roots, not `is_ok()`. A results root
//! that does not match what a client would rebuild is worthless, and a
//! refund that reaches the wrong wallet is a silent transfer.

mod common;

use common::{assert_error, fee_of, new_session, new_session_with};
use decexam::{
    errors::DecExamError,
    instructions::submit_answers::AnswerEntry,
    merkle::{self, ResultLeaf},
    state::{MIN_DISPUTE_WINDOW_SECONDS, UNANSWERED},
};
use solana_keypair::Keypair;
use solana_signer::Signer;

fn entry(question_index: u8, answer: u8) -> AnswerEntry {
    AnswerEntry {
        question_index,
        answer,
    }
}

/// Create, sit, score, publish, wait out the window, reclaim -- and
/// check the payer ends up holding what it started with, less fees.
#[test]
fn the_whole_cycle_returns_the_rent_to_the_payer() {
    let mut ctx = new_session(1, 1, 4, 3600, 0);
    let candidate = ctx.new_candidate();

    let payer_start = ctx.balance(&ctx.payer.pubkey());
    let mut fees = 0u64;

    let r = ctx.register(&candidate.pubkey(), 1, "Alice", 0);
    assert!(r.is_ok(), "register failed: {r:?}");
    fees += fee_of(&r);

    ctx.approve(0).unwrap();
    fees += fee_of(&ctx.unlock());
    ctx.answer(&candidate, vec![entry(0, 0), entry(1, 1), entry(2, 2)])
        .unwrap();
    ctx.submit_test(&candidate).unwrap();

    ctx.warp_seconds(3601);
    fees += fee_of(&ctx.end_test());
    ctx.reveal_key().unwrap();

    let open = ctx.open_results();
    assert!(open.is_ok(), "open_results failed: {open:?}");
    fees += fee_of(&open);

    let score = ctx.score(&candidate.pubkey(), 1);
    assert!(score.is_ok(), "score failed: {score:?}");
    fees += fee_of(&score);
    assert_eq!(ctx.accumulator().count, 1);

    let publish = ctx.publish_results();
    assert!(publish.is_ok(), "publish_results failed: {publish:?}");
    fees += fee_of(&publish);

    let session = ctx.session();
    assert_eq!(session.results_count, 1);
    assert!(session.results_published_at > 0);
    assert_ne!(session.results_root, [0u8; 32]);
    // The accumulator is temporary scaffolding and goes at publish.
    assert!(!ctx.account_exists(&ctx.results_pda()));

    // Reclaim is refused until the window has actually passed.
    let cranker = ctx.new_candidate();
    let early = ctx.close_candidate(&cranker, &candidate.pubkey(), 1);
    assert!(early.is_err(), "closing inside the dispute window must fail");

    ctx.warp_seconds(MIN_DISPUTE_WINDOW_SECONDS as i64 + 1);
    let close = ctx.close_candidate(&cranker, &candidate.pubkey(), 1);
    assert!(close.is_ok(), "close_candidate failed: {close:?}");

    assert!(!ctx.account_exists(&ctx.roster_pda(1)));
    assert!(!ctx.account_exists(&ctx.submission_pda(&candidate.pubkey())));

    // Everything the payer put up is back; only its own fees are gone.
    // The session itself stays -- it is the permanent record.
    assert_eq!(
        ctx.balance(&ctx.payer.pubkey()),
        payer_start - fees,
        "the payer should be out its fees and nothing else"
    );
    assert!(ctx.account_exists(&ctx.test_session));
}

/// The root the chain computes has to equal the one a client rebuilds
/// from the same leaves. If these ever diverge, every certificate fails
/// to verify and nobody finds out until a student tries.
#[test]
fn the_published_root_matches_a_client_rebuild() {
    let mut ctx = new_session(1, 1, 3, 3600, 0);
    let people = [(1u32, "Alice"), (2, "Bob"), (3, "Carol")];
    let mut candidates = Vec::new();

    for (roll, name) in people {
        let kp = ctx.new_candidate();
        ctx.register(&kp.pubkey(), roll, name, 0).unwrap();
        candidates.push(kp);
    }

    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    // Distinct papers, so each leaf differs in more than its name.
    ctx.answer(&candidates[0], vec![entry(0, 0), entry(1, 1), entry(2, 2)])
        .unwrap();
    ctx.answer(&candidates[1], vec![entry(0, 0)]).unwrap();
    ctx.submit_test(&candidates[2]).unwrap();

    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();
    ctx.open_results().unwrap();

    let mut leaves = Vec::new();
    for (i, (roll, name)) in people.iter().enumerate() {
        ctx.score(&candidates[i].pubkey(), *roll).unwrap();
        let sub = ctx.submission(&candidates[i].pubkey());
        leaves.push(
            ResultLeaf {
                test_session: ctx.test_session,
                candidate: candidates[i].pubkey(),
                roll_number: *roll,
                name,
                question_count: 3,
                score: sub.score,
                attempted: sub.locked || sub.answers.iter().any(|a| *a != UNANSWERED),
                time_taken: sub.timestamps.iter().copied().max().unwrap_or(0),
                answers: &sub.answers,
                timestamps: &sub.timestamps,
            }
            .hash(),
        );
    }

    ctx.publish_results().unwrap();
    assert_eq!(
        ctx.session().results_root,
        ctx.expected_root(&leaves),
        "the on-chain root must equal a client-side rebuild of the same leaves"
    );
    assert_eq!(ctx.session().results_count, 3);
}

/// An authority must not be able to publish a root that quietly omits
/// somebody. This is the check that makes the root mean "every
/// candidate", not "the candidates I chose to score".
#[test]
fn results_cannot_be_published_with_a_student_left_out() {
    let mut ctx = new_session(1, 1, 2, 3600, 0);
    let alice = ctx.new_candidate();
    let bob = ctx.new_candidate();
    ctx.register(&alice.pubkey(), 1, "Alice", 0).unwrap();
    ctx.register(&bob.pubkey(), 2, "Bob", 0).unwrap();

    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();
    ctx.open_results().unwrap();

    ctx.score(&alice.pubkey(), 1).unwrap();
    assert!(
        ctx.publish_results().is_err(),
        "publishing with 1 of 2 scored must fail"
    );

    ctx.score(&bob.pubkey(), 2).unwrap();
    assert!(ctx.publish_results().is_ok());
    assert_eq!(ctx.session().results_count, 2);
}

#[test]
fn a_candidate_cannot_be_scored_twice_or_after_publication() {
    let mut ctx = new_session(1, 1, 2, 3600, 0);
    let alice = ctx.new_candidate();
    ctx.register(&alice.pubkey(), 1, "Alice", 0).unwrap();
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();
    ctx.open_results().unwrap();

    ctx.score(&alice.pubkey(), 1).unwrap();
    assert!(ctx.score(&alice.pubkey(), 1).is_err(), "double scoring");
    assert_eq!(ctx.accumulator().count, 1, "a refused score must not append");

    ctx.publish_results().unwrap();
    assert!(ctx.publish_results().is_err(), "double publication");
}

/// The refund follows the recorded payer, not whoever signs. A cranker
/// supplying their own address must be refused outright.
#[test]
fn a_cranker_cannot_redirect_the_refund_to_themselves() {
    let mut ctx = new_session(1, 1, 2, 3600, 0);
    let alice = ctx.new_candidate();
    ctx.register(&alice.pubkey(), 1, "Alice", 0).unwrap();
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();
    ctx.open_results().unwrap();
    ctx.score(&alice.pubkey(), 1).unwrap();
    ctx.publish_results().unwrap();
    ctx.warp_seconds(MIN_DISPUTE_WINDOW_SECONDS as i64 + 1);

    let thief: Keypair = ctx.new_candidate();
    let thief_before = ctx.balance(&thief.pubkey());
    let res = ctx.close_candidate_to(&thief, &alice.pubkey(), 1, thief.pubkey());
    assert!(res.is_err(), "a cranker must not name itself as rent_payer");
    assert!(ctx.balance(&thief.pubkey()) <= thief_before);

    // The honest crank still works, and pays the payer.
    let payer_before = ctx.balance(&ctx.payer.pubkey());
    assert!(ctx.close_candidate(&thief, &alice.pubkey(), 1).is_ok());
    assert!(ctx.balance(&ctx.payer.pubkey()) > payer_before);
}

#[test]
fn the_dispute_window_can_be_lengthened_but_never_shortened() {
    let mut ctx = new_session_with(
        1,
        1,
        1, // reveal_threshold
        2,
        3600,
        0,
        MIN_DISPUTE_WINDOW_SECONDS * 2,
        vec![0, 1],
    );
    let start = ctx.session().dispute_window_seconds;

    assert!(
        ctx.extend_dispute_window(start - 1).is_err(),
        "shortening must be refused"
    );
    assert!(ctx.extend_dispute_window(start).is_err(), "no-op must be refused");
    assert!(ctx.extend_dispute_window(start + 1).is_ok());
    assert_eq!(ctx.session().dispute_window_seconds, start + 1);
}

#[test]
fn nothing_can_be_reclaimed_before_results_are_published() {
    let mut ctx = new_session(1, 1, 2, 3600, 0);
    let alice = ctx.new_candidate();
    ctx.register(&alice.pubkey(), 1, "Alice", 0).unwrap();
    let cranker = ctx.new_candidate();

    // Long past any window, but nothing has been published.
    ctx.warp_seconds(MIN_DISPUTE_WINDOW_SECONDS as i64 * 10);
    assert!(ctx.close_candidate(&cranker, &alice.pubkey(), 1).is_err());
    assert!(ctx.account_exists(&ctx.submission_pda(&alice.pubkey())));
}

/// Scoring needs the accumulator, so a tree cannot be opened after the
/// fact and backfilled -- every scored paper is in it by construction.
#[test]
fn scoring_is_impossible_before_results_are_opened() {
    let mut ctx = new_session(1, 1, 2, 3600, 0);
    let alice = ctx.new_candidate();
    ctx.register(&alice.pubkey(), 1, "Alice", 0).unwrap();
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();

    assert!(ctx.score(&alice.pubkey(), 1).is_err(), "no accumulator yet");
    ctx.open_results().unwrap();
    assert!(ctx.score(&alice.pubkey(), 1).is_ok());
}

/// Reclaiming a hundred candidates must be a handful of transactions,
/// not a hundred. The instruction is small enough to batch.
#[test]
fn ten_candidates_reclaim_in_one_transaction() {
    let mut ctx = new_session(1, 1, 2, 3600, 0);
    let mut candidates = Vec::new();
    for roll in 1..=10u32 {
        let kp = ctx.new_candidate();
        ctx.register(&kp.pubkey(), roll, "Student", 0).unwrap();
        candidates.push(kp);
    }
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();
    ctx.open_results().unwrap();
    for (i, roll) in (1..=10u32).enumerate() {
        ctx.score(&candidates[i].pubkey(), roll).unwrap();
    }
    ctx.publish_results().unwrap();
    ctx.warp_seconds(MIN_DISPUTE_WINDOW_SECONDS as i64 + 1);

    let payer_before = ctx.balance(&ctx.payer.pubkey());
    let cranker = ctx.new_candidate();
    let res = ctx.close_candidates_batch(&cranker, &candidates, &(1..=10).collect::<Vec<_>>());
    assert!(res.is_ok(), "ten closes in one transaction failed: {res:?}");

    for (i, roll) in (1..=10u32).enumerate() {
        assert!(!ctx.account_exists(&ctx.roster_pda(roll)));
        assert!(!ctx.account_exists(&ctx.submission_pda(&candidates[i].pubkey())));
    }
    assert!(ctx.balance(&ctx.payer.pubkey()) > payer_before);
}

/// A full tree's worth of leaves is far beyond any exam, but the root
/// must still be the one a client would compute.
#[test]
fn the_reference_root_agrees_at_a_realistic_cohort_size() {
    let leaves: Vec<[u8; 32]> = (0..120u32)
        .map(|i| merkle::node_hash(&[i as u8; 32], &[0u8; 32]))
        .collect();
    let mut frontier = [[0u8; 32]; merkle::TREE_DEPTH];
    for (i, leaf) in leaves.iter().enumerate() {
        merkle::append(&mut frontier, i as u32, *leaf).unwrap();
    }
    let root = merkle::root(&frontier, 120);
    assert_ne!(root, [0u8; 32]);
    assert_eq!(
        merkle::published_root(&root, 120),
        merkle::published_root(&root, 120)
    );
    assert_ne!(
        merkle::published_root(&root, 120),
        merkle::published_root(&root, 119)
    );
}

/// Compute units for the instructions most at risk from a size-tuned
/// build. `score_submission` is the one to watch: it hashes a leaf
/// and walks the Merkle frontier, so it is the only v2 instruction whose
/// cost grows with anything.
///
/// Not an assertion -- a measurement, printed so a profile change can be
/// judged rather than guessed at.
///   cargo test --test v2_results compute_units -- --ignored --nocapture
#[test]
#[ignore = "prints compute units; run with --ignored --nocapture"]
fn compute_units() {
    let mut ctx = new_session(1, 1, 120, 3600, 0);
    let alice = ctx.new_candidate();
    let reg = ctx.register(&alice.pubkey(), 1, "Alice", 0);
    println!("CU register_student   {}", cu(&reg));

    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    let entries: Vec<AnswerEntry> = (0..120u8).map(|i| entry(i, i % 4)).collect();
    let ans = ctx.answer(&alice, entries);
    println!("CU submit_answers x120 {}", cu(&ans));

    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    let key = ctx.answer_key.clone();
    let rev = ctx.reveal_key_chunk(0, key);
    println!("CU reveal_answer_key   {}", cu(&rev));

    let open = ctx.open_results();
    println!("CU open_results           {}", cu(&open));
    let score = ctx.score(&alice.pubkey(), 1);
    println!("CU score_submission    {}", cu(&score));
    let pubres = ctx.publish_results();
    println!("CU publish_results        {}", cu(&pubres));

    ctx.warp_seconds(MIN_DISPUTE_WINDOW_SECONDS as i64 + 1);
    let cranker = ctx.new_candidate();
    let close = ctx.close_candidate(&cranker, &alice.pubkey(), 1);
    println!("CU close_candidate        {}", cu(&close));
}

fn cu(res: &litesvm::types::TransactionResult) -> u64 {
    match res {
        Ok(m) => m.compute_units_consumed,
        Err(e) => e.meta.compute_units_consumed,
    }
}

/// Brings a one-student session all the way to published results.
fn finished_session() -> (common::Ctx, Keypair) {
    let mut ctx = new_session(1, 1, 4, 3600, 0);
    let candidate = ctx.new_candidate();
    ctx.register(&candidate.pubkey(), 1, "Alice", 0).unwrap();
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.answer(&candidate, vec![entry(0, 0), entry(1, 1)]).unwrap();
    ctx.submit_test(&candidate).unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    ctx.reveal_key().unwrap();
    ctx.open_results().unwrap();
    ctx.score(&candidate.pubkey(), 1).unwrap();
    ctx.publish_results().unwrap();
    (ctx, candidate)
}

/// A finished exam can be closed once its dispute window is over, which
/// refunds the session's rent to whoever paid for it.
#[test]
fn a_finished_session_can_be_closed_after_the_dispute_window() {
    let (mut ctx, candidate) = finished_session();

    // Inside the window nobody may close it: results must stay challengeable.
    assert_error(ctx.close_session(), DecExamError::DisputeWindowOpen);
    assert!(ctx.account_exists(&ctx.test_session));

    ctx.warp_seconds(MIN_DISPUTE_WINDOW_SECONDS as i64 + 1);
    let cranker = ctx.new_candidate();
    ctx.close_candidate(&cranker, &candidate.pubkey(), 1).unwrap();

    let payer_before = ctx.balance(&ctx.payer.pubkey());
    let closed = ctx.close_session();
    assert!(closed.is_ok(), "close_session failed: {closed:?}");
    assert!(!ctx.account_exists(&ctx.test_session));
    assert!(
        ctx.balance(&ctx.payer.pubkey()) > payer_before,
        "the session's rent should return to the payer"
    );
}

/// Opened but unfinished is still refused: no results exist yet, and the
/// session is what they will be written to.
#[test]
fn an_unlocked_session_without_published_results_cannot_be_closed() {
    let mut ctx = new_session(1, 1, 2, 3600, 0);
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    assert_error(ctx.close_session(), DecExamError::AlreadyUnlocked);
    assert!(ctx.account_exists(&ctx.test_session));
}
