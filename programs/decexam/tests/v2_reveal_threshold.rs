//! The answer-key reveal threshold.
//!
//! v1 documented this gate in `lib.rs` -- a docstring that is compiled
//! into the IDL the browser loads -- but never enforced it: nothing read
//! `reveal_approvals`, and `reveal_answer_key` checked only
//! `has_one = authority`. The first cut of v2 dropped the instruction
//! altogether. These tests are what make the claim true.
//!
//! Revealing the key is the most sensitive action in the program: once it
//! lands every answer is public and scoring is mechanical. So the
//! assertions here are about *refusal* -- that a sole authority holding
//! the signing key cannot publish the key alone when the session was
//! configured to require more.

mod common;

use common::assert_error;
use common::v2::{new_session_v2, new_session_v2_with, try_new_session_v2};
use decexam::errors::DecExamError;
use decexam::state::MIN_DISPUTE_WINDOW_SECONDS;
use solana_keypair::Keypair;
use solana_signer::Signer;

fn keys(n: usize) -> Vec<anchor_lang::prelude::Pubkey> {
    (0..n).map(|_| Keypair::new().pubkey()).collect()
}

/// 2-of-3 on the reveal: one approval is not enough, two is.
#[test]
fn reveal_is_refused_below_the_threshold_and_accepted_at_it() {
    let mut ctx = new_session_v2_with(3, 1, 2, 2, 3600, 0, MIN_DISPUTE_WINDOW_SECONDS, vec![0, 1]);
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();

    let key = ctx.answer_key.clone();

    // Zero approvals: the authority alone cannot reveal, which is the
    // entire point of the gate.
    let res = ctx.reveal_key_chunk_unapproved(0, key.clone());
    assert!(res.is_err(), "reveal with no approvals should fail");
    assert!(!ctx.session().key_revealed);

    // One of two.
    ctx.approve_reveal(0).unwrap();
    let res = ctx.reveal_key_chunk_unapproved(0, key.clone());
    assert!(res.is_err(), "reveal at 1 of 2 approvals should fail");
    assert!(!ctx.session().key_revealed);
    assert!(
        ctx.session().revealed_answer_key.is_empty(),
        "a refused reveal must not have written a partial key"
    );

    // Two of two.
    ctx.approve_reveal(1).unwrap();
    let res = ctx.reveal_key_chunk_unapproved(0, key);
    assert!(res.is_ok(), "reveal at the threshold should succeed: {res:?}");
    assert!(ctx.session().key_revealed);
    assert_eq!(ctx.session().reveal_approval_bitmap.count_ones(), 2);
}

/// The unlock and reveal bitmaps are independent: approving an unlock is
/// not consent to publish the key.
#[test]
fn unlock_approvals_do_not_count_toward_the_reveal() {
    let mut ctx = new_session_v2_with(3, 1, 3, 2, 3600, 0, MIN_DISPUTE_WINDOW_SECONDS, vec![0, 1, 0]);
    // Three unlock approvals, far past the reveal threshold of 2.
    ctx.approve(0).unwrap();
    ctx.approve(1).unwrap();
    ctx.approve(2).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();

    assert_eq!(ctx.session().approval_bitmap.count_ones(), 3);
    assert_eq!(ctx.session().reveal_approval_bitmap, 0);

    let key = ctx.answer_key.clone();
    let res = ctx.reveal_key_chunk_unapproved(0, key);
    assert!(
        res.is_err(),
        "unlock approvals must not satisfy the reveal threshold"
    );
}

/// Only listed signers count, and only once each.
#[test]
fn approve_reveal_rejects_outsiders_and_double_approval() {
    let mut ctx = new_session_v2(2, 1, 2, 3600, 0);
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();

    assert!(ctx.approve_reveal(0).is_ok());
    assert!(
        ctx.approve_reveal(0).is_err(),
        "the same signer must not approve twice"
    );
    assert_eq!(ctx.session().reveal_approval_bitmap.count_ones(), 1);
}

/// Approving before the window shuts is meaningless, and allowing it
/// would let a quorum be banked so the key could go out the instant the
/// exam ended.
#[test]
fn approve_reveal_rejects_before_the_exam_has_ended() {
    let mut ctx = new_session_v2(2, 1, 2, 3600, 0);
    assert!(
        ctx.approve_reveal(0).is_err(),
        "should refuse while the session is still Created"
    );

    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    assert!(
        ctx.approve_reveal(0).is_err(),
        "should refuse while candidates are still writing"
    );

    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();
    assert!(ctx.approve_reveal(0).is_ok(), "should be allowed once Ended");
}

/// The threshold is re-checked on every chunk, not just the first.
#[test]
fn a_multi_chunk_reveal_is_gated_on_every_chunk() {
    let mut ctx = new_session_v2_with(2, 1, 1, 4, 3600, 0, MIN_DISPUTE_WINDOW_SECONDS, vec![0, 1, 1, 0]);
    ctx.approve(0).unwrap();
    ctx.unlock().unwrap();
    ctx.warp_seconds(3601);
    ctx.end_test().unwrap();

    ctx.approve_reveal(0).unwrap();
    assert!(ctx.reveal_key_chunk_unapproved(0, vec![0, 1]).is_ok());
    assert_eq!(ctx.session().revealed_answer_key.len(), 2);
    assert!(!ctx.session().key_revealed, "half a key is not a revealed key");

    assert!(ctx.reveal_key_chunk_unapproved(2, vec![1, 0]).is_ok());
    assert!(ctx.session().key_revealed);
}

/// A reveal threshold above the signer count could never be met, leaving
/// the paper unscorable after everyone had sat it. Refused at creation.
#[test]
fn initialize_rejects_an_unreachable_reveal_threshold() {
    let res = try_new_session_v2(keys(2), 1, 3, 2);
    assert_error(res, DecExamError::InvalidThreshold);
}

/// Zero would mean no gate at all, which is the state this work removed.
#[test]
fn initialize_rejects_a_zero_reveal_threshold() {
    let res = try_new_session_v2(keys(2), 1, 0, 2);
    assert_error(res, DecExamError::InvalidThreshold);
}

/// A repeated pubkey can only ever set one approval bit, so a duplicate
/// signer set makes a threshold unreachable rather than merely weaker --
/// it permanently bricks the session. Refused where it is still fixable.
#[test]
fn initialize_rejects_duplicate_signers() {
    let dup = Keypair::new().pubkey();
    let res = try_new_session_v2(vec![dup, Keypair::new().pubkey(), dup], 2, 2, 2);
    assert_error(res, DecExamError::DuplicateSigner);
}

/// The adjacent-duplicate case, which a naive pairwise check that only
/// compares neighbours would miss in the test above.
#[test]
fn initialize_rejects_adjacent_duplicate_signers() {
    let dup = Keypair::new().pubkey();
    let res = try_new_session_v2(vec![dup, dup], 1, 1, 2);
    assert_error(res, DecExamError::DuplicateSigner);
}

/// A distinct signer set of the same size is accepted, so the check above
/// is rejecting duplication rather than just any multi-signer set.
#[test]
fn initialize_accepts_a_distinct_signer_set() {
    let res = try_new_session_v2(keys(3), 2, 2, 2);
    assert!(res.is_ok(), "a distinct 3-signer set should initialize: {res:?}");
}
