//! Same differential idea again, for the account every *student* pays rent
//! for (`submit_answer`/`submit_test`'s `init_if_needed`). Of the three
//! space_for functions this is the highest real-money stakes: an
//! under-allocation here doesn't just risk one creator's session, it risks
//! every student who registers for it.
#![no_main]

use anchor_lang::prelude::Pubkey;
use anchor_lang::AccountSerialize;
use arbitrary::Arbitrary;
use decexam::state::CandidateSubmission;
use libfuzzer_sys::fuzz_target;

#[derive(Debug, Arbitrary)]
struct RawInput {
    question_count: u8,
    answer_byte_cap: u8,
}

fuzz_target!(|raw: RawInput| {
    let computed = CandidateSubmission::space_for(raw.question_count, raw.answer_byte_cap);

    let q = raw.question_count as usize;
    let submission = CandidateSubmission {
        candidate: Pubkey::default(),
        test_session: Pubkey::default(),
        answers: vec![vec![0u8; raw.answer_byte_cap as usize]; q],
        timestamps: vec![0u32; q],
        locked: false,
        score: 0,
        scored: false,
        bump: 0,
    };

    let mut buf = Vec::new();
    submission
        .try_serialize(&mut buf)
        .expect("serialize must never fail for a struct built from in-range Rust values");

    assert_eq!(
        computed,
        buf.len(),
        "CandidateSubmission::space_for({}, {}) computed {computed} bytes but the real struct serializes to {}",
        raw.question_count,
        raw.answer_byte_cap,
        buf.len()
    );
});
