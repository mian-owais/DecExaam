//! The v2 layouts are the whole reason the cost work is worth doing, and
//! `space_for` is the only thing standing between a correct size and an
//! account that either cannot be written to or quietly overpays rent
//! forever. v1 asserted only `is_ok()` at the worst case, which catches
//! "too small to create" and nothing else -- a formula 200 bytes over
//! would have passed it on every session ever made.
//!
//! So these compare `space_for` against what Borsh actually writes, at
//! sizes across the range rather than only the ceiling, and keep the
//! worst case under the CPI limit that bounds account creation.

use anchor_lang::{AnchorSerialize, Discriminator, Space};
use decexam::state::{
    CandidateSubmissionV2, RentPayerKind, TestSessionV2, TestStatus, MAX_QUESTIONS,
    MAX_SESSION_NAME_LEN, MAX_SIGNERS, MAX_URI_LEN,
};
use solana_program::pubkey::Pubkey;

/// `init` creates an account through a CPI from this program to the System
/// Program, and that is bounded by `MAX_PERMITTED_DATA_INCREASE` -- not by
/// the System Program's own 10 MiB `create_account` cap, which only
/// applies to a direct top-level call. Conflating the two is how a size
/// ceiling gets set ten thousand times too high.
const MAX_PERMITTED_DATA_INCREASE: usize = 10_240;

fn session_with(num_signers: usize, question_count: u8, name_len: usize, uri_len: usize) -> TestSessionV2 {
    TestSessionV2 {
        layout_version: 2,
        authority: Pubkey::new_unique(),
        rent_payer: Pubkey::new_unique(),
        name: "n".repeat(name_len),
        signers: (0..num_signers).map(|_| Pubkey::new_unique()).collect(),
        threshold: 1,
        reveal_threshold: 1,
        reveal_approval_bitmap: 0,
        approval_bitmap: 0,
        start_time: 0,
        is_unlocked: false,
        question_count,
        duration_seconds: 3600,
        questions_content_hash: [0u8; 32],
        questions_uri: "u".repeat(uri_len),
        content_key_commitment: [0u8; 32],
        questions_decryption_key: [0u8; 32],
        content_key_revealed: false,
        answer_key_commitment: [0u8; 32],
        // Sized as it will be once fully revealed: that is the state the
        // account has to hold, and `reveal_answer_key_v2` cannot realloc.
        revealed_answer_key: vec![0u8; question_count as usize],
        key_revealed: false,
        salt: [0u8; 32],
        status: TestStatus::Created,
        dispute_window_seconds: 0,
        submissions_count: 0,
        results_count: 0,
        results_root: [0u8; 32],
        results_published_at: 0,
        bump: 255,
    }
}

fn submission_with(question_count: u8) -> CandidateSubmissionV2 {
    let q = question_count as usize;
    CandidateSubmissionV2 {
        layout_version: 2,
        candidate: Pubkey::new_unique(),
        test_session: Pubkey::new_unique(),
        roll_number: 1,
        rent_payer_kind: RentPayerKind::Sponsor,
        answers: vec![0u8; q],
        timestamps: vec![0u16; q],
        locked: false,
        score: 0,
        scored: false,
        bump: 255,
    }
}

#[test]
fn session_space_matches_what_borsh_writes() {
    for &signers in &[1usize, 3, MAX_SIGNERS] {
        for &questions in &[0u8, 1, 20, 50, MAX_QUESTIONS as u8] {
            for &(name, uri) in &[(0usize, 0usize), (40, 72), (MAX_SESSION_NAME_LEN, MAX_URI_LEN)] {
                let account = session_with(signers, questions, name, uri);
                let mut serialized = Vec::new();
                account.serialize(&mut serialized).expect("serialize");
                let expected = TestSessionV2::DISCRIMINATOR.len() + serialized.len();
                assert_eq!(
                    TestSessionV2::space_for(signers, questions, name, uri),
                    expected,
                    "space_for({signers}, {questions}, {name}, {uri}) disagrees with Borsh"
                );
            }
        }
    }
}

#[test]
fn submission_space_matches_what_borsh_writes() {
    for questions in [0u8, 1, 7, 30, 50, MAX_QUESTIONS as u8] {
        let account = submission_with(questions);
        let mut serialized = Vec::new();
        account.serialize(&mut serialized).expect("serialize");
        let expected = CandidateSubmissionV2::DISCRIMINATOR.len() + serialized.len();
        assert_eq!(
            CandidateSubmissionV2::space_for(questions),
            expected,
            "space_for({questions}) disagrees with Borsh"
        );
    }
}

/// The formulas the cost model is quoted from. If either of these moves,
/// every SOL figure in the plan and in `rentEstimate.ts` is stale.
///
/// The session figure went 649 -> 651 when `reveal_threshold` and
/// `reveal_approval_bitmap` were added to gate the answer-key reveal. Two
/// bytes on one permanent account per exam; the student-facing
/// `CandidateSubmissionV2` numbers, which are the ones multiplied by the
/// roster size, did not move. `rentEstimate.ts`'s `testSessionV2Size`
/// mirrors this and had to change with it.
#[test]
fn v2_sizes_are_the_ones_the_cost_model_assumes() {
    assert_eq!(CandidateSubmissionV2::space_for(120), 450);
    assert_eq!(CandidateSubmissionV2::space_for(30), 180);
    assert_eq!(TestSessionV2::space_for(3, 120, 40, 72), 651);
}

/// From one question up, not from zero.
///
/// v1's submission is `85 + 9q` and v2's is `90 + 3q`: the six extra
/// fixed bytes -- `layout_version`, `roll_number` and `rent_payer_kind`
/// -- make v2 five bytes larger on an exam with no questions, and win
/// back six bytes on every question after the first. A zero-question
/// exam is not a thing anyone can create, so the crossover is at the
/// smallest real exam there is.
#[test]
fn v2_beats_v1_at_every_real_question_count() {
    use decexam::state::{CandidateSubmission, TestSession};
    assert!(
        CandidateSubmissionV2::space_for(0) > CandidateSubmission::space_for(0, 1),
        "if this ever flips, the comment above is wrong and the loop should start at 0"
    );
    for questions in 1u8..=120 {
        assert!(
            CandidateSubmissionV2::space_for(questions) < CandidateSubmission::space_for(questions, 1),
            "submission v2 should be smaller at q={questions}"
        );
        assert!(
            TestSessionV2::space_for(3, questions, 40, 72) < TestSession::space_for(3, questions, 1, 40, 72),
            "session v2 should be smaller at q={questions}"
        );
    }
}

#[test]
fn worst_case_stays_under_the_cpi_limit() {
    let session = TestSessionV2::space_for(
        MAX_SIGNERS,
        MAX_QUESTIONS as u8,
        MAX_SESSION_NAME_LEN,
        MAX_URI_LEN,
    );
    let submission = CandidateSubmissionV2::space_for(MAX_QUESTIONS as u8);
    assert!(
        session < MAX_PERMITTED_DATA_INCREASE,
        "worst-case session is {session} bytes"
    );
    assert!(
        submission < MAX_PERMITTED_DATA_INCREASE,
        "worst-case submission is {submission} bytes"
    );
}

/// `space_for` at the maximum of every parameter must agree with what
/// `InitSpace` reserves, or the two sizing routes disagree about the same
/// account.
#[test]
fn space_for_at_maximum_matches_init_space() {
    assert_eq!(
        TestSessionV2::space_for(MAX_SIGNERS, MAX_QUESTIONS as u8, MAX_SESSION_NAME_LEN, MAX_URI_LEN),
        8 + TestSessionV2::INIT_SPACE
    );
    assert_eq!(
        CandidateSubmissionV2::space_for(MAX_QUESTIONS as u8),
        8 + CandidateSubmissionV2::INIT_SPACE
    );
}

/// Refund routing is where a bug moves money silently, so each variant is
/// checked to return its own address and, just as importantly, not either
/// of the other two.
#[test]
fn every_payer_kind_refunds_its_own_address() {
    let authority = Pubkey::new_unique();
    let sponsor = Pubkey::new_unique();
    let candidate = Pubkey::new_unique();

    for (kind, expected) in [
        (RentPayerKind::Authority, authority),
        (RentPayerKind::Sponsor, sponsor),
        (RentPayerKind::Candidate, candidate),
    ] {
        let target = kind.refund_target(authority, sponsor, candidate);
        assert_eq!(target, expected, "{kind:?} refunded the wrong address");
        for other in [authority, sponsor, candidate] {
            if other != expected {
                assert_ne!(target, other, "{kind:?} refunded {other}");
            }
        }
    }
}

/// One byte, and it has to stay one byte: the reason this is a
/// discriminant rather than a stored `Pubkey` is 32 bytes per student.
#[test]
fn payer_kind_costs_one_byte() {
    assert_eq!(RentPayerKind::INIT_SPACE, 1);
    let mut encoded = Vec::new();
    RentPayerKind::Sponsor.serialize(&mut encoded).expect("serialize");
    assert_eq!(encoded.len(), 1);
}
