//! Differential fuzz: does `TestSession::space_for(...)` ever disagree with
//! what a fully-populated `TestSession` at those same dimensions actually
//! serializes to?
//!
//! This matters because `space_for` runs completely unvalidated -- the
//! program's own `require!` bounds checks (question_count <= MAX_QUESTIONS,
//! answer_byte_cap <= MAX_ANSWER_BYTES, signers.len() <= MAX_SIGNERS, ...)
//! live in `initialize_test_session`'s *handler*, which only runs after
//! Anchor's `#[account(init, space = space_for(...))]` has already tried to
//! allocate that space via a CPI to the System Program. So this probes well
//! past every one of those ceilings, not up to them -- an out-of-spec input
//! reaching `space_for` is exactly the scenario the handler's later
//! `require!`s are too late to prevent from computing a bad size first.
//!
//! "Fully populated," not "just-initialized empty," is the correct
//! comparison: `revealed_answer_key` starts empty and grows in place as
//! `reveal_answer_key` is called, so a session's account never needs to be
//! resized after `init` -- meaning `space_for` has to be correct for the
//! worst shape this exact account can ever grow into during its real
//! lifecycle, not its day-one shape.
#![no_main]

use anchor_lang::prelude::Pubkey;
use anchor_lang::AccountSerialize;
use arbitrary::Arbitrary;
use decexam::state::{QuestionAnswerKey, TestSession, TestStatus, MAX_ACCEPTED_PER_QUESTION};
use libfuzzer_sys::fuzz_target;

#[derive(Debug, Arbitrary)]
struct RawInput {
    num_signers_raw: u16,
    question_count: u8,
    answer_byte_cap: u8,
    name_len_raw: u16,
    uri_len_raw: u16,
}

fuzz_target!(|raw: RawInput| {
    // Modulo-clamped only so one iteration can't try to allocate gigabytes
    // and stall the fuzzer's own corpus -- not to stay "in spec". 8192 is
    // comfortably past every real ceiling (MAX_SIGNERS=5, MAX_URI_LEN=200,
    // MAX_SESSION_NAME_LEN=80) while keeping each iteration fast.
    let num_signers = (raw.num_signers_raw as usize) % 2000;
    let name_len = (raw.name_len_raw as usize) % 8192;
    let uri_len = (raw.uri_len_raw as usize) % 8192;
    let question_count = raw.question_count;
    let answer_byte_cap = raw.answer_byte_cap;

    // 1. Must never panic for ANY input shape, in- or out-of-spec --
    //    with overflow-checks=true (see fuzz/Cargo.toml), an arithmetic
    //    overflow inside space_for's own multiplication/addition chain
    //    surfaces here as a panic rather than silently wrapping.
    let computed = TestSession::space_for(num_signers, question_count, answer_byte_cap, name_len, uri_len);

    // 2. Build the real, fully-populated struct at the same dimensions and
    //    compare its true serialized length. QuestionAnswerKey entries
    //    always hold exactly MAX_ACCEPTED_PER_QUESTION variants -- that's
    //    what space_for itself assumes (see its `answer_key_entry_size`
    //    calculation, which multiplies by the *constant*, not a runtime
    //    count), so this has to match that assumption to be a fair
    //    comparison rather than a false mismatch.
    let entry = QuestionAnswerKey {
        accepted: vec![vec![0u8; answer_byte_cap as usize]; MAX_ACCEPTED_PER_QUESTION],
    };
    let session = TestSession {
        authority: Pubkey::default(),
        name: "x".repeat(name_len),
        signers: vec![Pubkey::default(); num_signers],
        threshold: 0,
        approvals: vec![Pubkey::default(); num_signers],
        start_time: 0,
        is_unlocked: false,
        question_count,
        duration_seconds: 0,
        questions_content_hash: [0u8; 32],
        questions_uri: "x".repeat(uri_len),
        content_key_commitment: [0u8; 32],
        questions_decryption_key: [0u8; 32],
        content_key_revealed: false,
        answer_key_commitment: [0u8; 32],
        revealed_answer_key: vec![entry; question_count as usize],
        key_revealed: false,
        reveal_approvals: vec![Pubkey::default(); num_signers],
        salt: [0u8; 32],
        status: TestStatus::Created,
        answer_byte_cap,
        bump: 0,
    };

    let mut buf = Vec::new();
    session
        .try_serialize(&mut buf)
        .expect("serialize must never fail for a struct built from in-range Rust values");

    assert_eq!(
        computed,
        buf.len(),
        "space_for({num_signers}, {question_count}, {answer_byte_cap}, {name_len}, {uri_len}) computed {computed} bytes \
         but the fully-populated struct serializes to {} -- an under-allocation would corrupt/panic on a later \
         reveal_answer_key write; an over-allocation silently wastes rent",
        buf.len()
    );
});
