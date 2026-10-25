//! Prints the true minimum account sizes, so the client-side floors in
//! solana.ts / accountVersion.ts are derived from the program rather than
//! from a hand-computed literal.
//!
//! These floors exist to rule out the "garbage-length hang" case before
//! Borsh sees an account (see listTestSessions). Setting one too HIGH is
//! not a safe direction to err: it silently drops legitimate accounts from
//! a list, which is what a stale 403 was doing to every 1-question v1
//! session on devnet.

use decexam::state::{CandidateSubmission, CandidateSubmissionV2, TestSession, TestSessionV2};

#[test]
fn print_minimum_sizes() {
    // (num_signers, question_count, answer_byte_cap, name_len, uri_len)
    println!("TestSession   min space_for(1,1,1,0,0) = {}", TestSession::space_for(1, 1, 1, 0, 0));
    println!("TestSession       space_for(1,1,0,0,0) = {}", TestSession::space_for(1, 1, 0, 0, 0));
    println!("TestSessionV2 min space_for(1,1,0,0)   = {}", TestSessionV2::space_for(1, 1, 0, 0));
    println!("CandidateSubmission   space_for(1,1)   = {}", CandidateSubmission::space_for(1, 1));
    println!("CandidateSubmissionV2 space_for(1)     = {}", CandidateSubmissionV2::space_for(1));
    println!("CandidateSubmissionV2 space_for(0)     = {}", CandidateSubmissionV2::space_for(0));
}

/// The floors the clients compute, pinned here.
///
/// Both are now derived in accountVersion.ts from the shared size
/// formulas rather than hardcoded, so this is a cross-language check that
/// those formulas still agree with the program. It exists because the
/// previous hardcoded v1 floor (403, attributed to a four-argument call to
/// a five-argument function) was 45 bytes too high and silently dropped
/// every 1-question session from the student-facing session list -- a
/// too-high floor has no loud failure mode.
#[test]
fn client_floors_are_not_above_the_true_minimum() {
    const CLIENT_V1_FLOOR: usize = 358;
    const CLIENT_V2_FLOOR: usize = 356;

    let true_v1 = TestSession::space_for(1, 1, 1, 0, 0);
    let true_v2 = TestSessionV2::space_for(1, 1, 0, 0);

    assert!(
        CLIENT_V1_FLOOR <= true_v1,
        "v1 floor {CLIENT_V1_FLOOR} exceeds the smallest real session ({true_v1}) -- it would drop valid accounts"
    );
    assert!(
        CLIENT_V2_FLOOR <= true_v2,
        "v2 floor {CLIENT_V2_FLOOR} exceeds the smallest real session ({true_v2}) -- it would drop valid accounts"
    );
}
