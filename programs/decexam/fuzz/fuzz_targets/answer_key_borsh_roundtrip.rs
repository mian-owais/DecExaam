//! `reveal_answer_key`'s `chunk: Vec<QuestionAnswerKey>` is a raw
//! *instruction argument*, not an `#[account]` field -- the `#[max_len]`
//! annotations on `QuestionAnswerKey`/`TestSession.revealed_answer_key`
//! bound account *storage*, but nothing stops a caller from submitting a
//! chunk whose `accepted` inner vectors are longer than MAX_ANSWER_BYTES or
//! more numerous than MAX_ACCEPTED_PER_QUESTION *before* that data is ever
//! appended to `revealed_answer_key`. This fuzzes arbitrary (unbounded)
//! `Vec<QuestionAnswerKey>` shapes through the exact Borsh round-trip the
//! chain would do, checking losslessness -- not whether the *program*
//! accepts an out-of-spec chunk (its handler-level checks are covered by
//! the deterministic test suite and the Trident instruction-sequence
//! fuzzer), but whether the encoding itself ever misbehaves on adversarial
//! nesting/lengths.
//!
//! `QuestionAnswerKey` isn't `arbitrary::Arbitrary` (adding that derive --
//! or the `arbitrary` dependency it needs -- to decexam's own Cargo.toml
//! would pull a fuzzing-only crate into the on-chain program's real
//! dependency tree for no reason). Fuzzing the raw `Vec<Vec<Vec<u8>>>` shape
//! directly and wrapping it into real `QuestionAnswerKey` values here
//! sidesteps that with zero changes to the program crate.
#![no_main]

use borsh::{BorshDeserialize, BorshSerialize};
use decexam::state::QuestionAnswerKey;
use libfuzzer_sys::fuzz_target;

fuzz_target!(|raw: Vec<Vec<Vec<u8>>>| {
    let table: Vec<QuestionAnswerKey> = raw.into_iter().map(|accepted| QuestionAnswerKey { accepted }).collect();

    let mut buf = Vec::new();
    table
        .serialize(&mut buf)
        .expect("Borsh serialization of an in-memory Vec<QuestionAnswerKey> must never fail");

    let decoded = <Vec<QuestionAnswerKey>>::try_from_slice(&buf)
        .expect("round-trip deserialize must succeed for bytes we just produced ourselves");

    assert_eq!(table.len(), decoded.len(), "round-trip changed the table's length");
    for (i, (original, round_tripped)) in table.iter().zip(decoded.iter()).enumerate() {
        assert_eq!(
            original.accepted, round_tripped.accepted,
            "entry {i} did not round-trip losslessly"
        );
    }
});
