//! Same differential idea as space_for_test_session.rs, for the other
//! account whose `init` space is computed before its handler validates
//! anything: `register_student`'s `require!(name.len() <= MAX_STUDENT_NAME_LEN)`
//! runs after `#[account(init, space = StudentRegistration::space_for(name.len()))]`
//! has already tried to allocate that space.
#![no_main]

use anchor_lang::prelude::Pubkey;
use anchor_lang::AccountSerialize;
use arbitrary::Arbitrary;
use decexam::state::StudentRegistration;
use libfuzzer_sys::fuzz_target;

#[derive(Debug, Arbitrary)]
struct RawInput {
    name_len_raw: u16,
    roll_number: u32,
}

fuzz_target!(|raw: RawInput| {
    let name_len = (raw.name_len_raw as usize) % 8192;

    let computed = StudentRegistration::space_for(name_len);

    let registration = StudentRegistration {
        test_session: Pubkey::default(),
        roll_number: raw.roll_number,
        name: "x".repeat(name_len),
        cnic_hash: [0u8; 32],
        bump: 0,
    };

    let mut buf = Vec::new();
    registration
        .try_serialize(&mut buf)
        .expect("serialize must never fail for a struct built from in-range Rust values");

    assert_eq!(
        computed,
        buf.len(),
        "StudentRegistration::space_for({name_len}) computed {computed} bytes but the real struct serializes to {}",
        buf.len()
    );
});
