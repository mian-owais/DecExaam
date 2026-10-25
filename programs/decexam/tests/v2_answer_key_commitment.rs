//! Cross-language pin for the v2 answer-key commitment.
//!
//! The commitment is checked on-chain at reveal, which is the worst
//! possible place to discover a disagreement: by then the exam has been
//! sat, and a mismatch leaves the session permanently unscorable with no
//! migration path. `answerKey.ts`'s `answerKeyCommitmentV2` builds the
//! same preimage in the browser, and nothing in either test suite would
//! otherwise notice the two drifting apart -- each would keep agreeing
//! with itself.
//!
//! The vectors below were produced by a third implementation (plain
//! Python sha256) rather than by either side of the code they pin, so
//! this file and `answerKey.property.test.ts` are both checked against a
//! value neither of them generated.

mod common;

use common::v2::answer_key_commitment_v2;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `sample_key` in common/v2.rs is `(0..n).map(|i| i % 4)`.
fn sample_key(n: u8) -> Vec<u8> {
    (0..n).map(|i| i % 4).collect()
}

const SALT_7: [u8; 32] = [7u8; 32];

#[test]
fn commitment_matches_the_cross_language_vectors() {
    assert_eq!(
        hex(&answer_key_commitment_v2(&[], &SALT_7)),
        "d48e9c85949f1cb9a7924d6e6623b8409d29f2e3c730e8d024dd948ae90c7af0",
        "empty key"
    );
    assert_eq!(
        hex(&answer_key_commitment_v2(&[0, 1], &SALT_7)),
        "8a2c47d5c4b733e1d714a02420788d8f2f0563d1603ac0498b1b85b11e09c9d2",
        "2 questions"
    );
    assert_eq!(
        hex(&answer_key_commitment_v2(&sample_key(4), &SALT_7)),
        "ce43ef14d31dec07e0607ec231b59da6c8d195041e19e96b233e969e8711a049",
        "4 questions"
    );
    assert_eq!(
        hex(&answer_key_commitment_v2(&sample_key(120), &SALT_7)),
        "1f5f342c9c5f1867dd8a5be4b9a9efca608691d8988e33b91ceb75acc9fd1303",
        "MAX_QUESTIONS"
    );
    assert_eq!(
        hex(&answer_key_commitment_v2(&[0xfe], &SALT_7)),
        "d107b8ae6f8ad91e727f23ddbd221c3c2e447ff32c370b810772b07a1714913f",
        "highest permitted answer byte"
    );

    let mut salt_b = [0u8; 32];
    for (i, slot) in salt_b.iter_mut().enumerate() {
        *slot = i as u8;
    }
    assert_eq!(
        hex(&answer_key_commitment_v2(&[0, 1], &salt_b)),
        "f06970fa614760c3e57b48072b13fca69f12e93e2a46615611a53caf7689f16a",
        "the salt is committed, not decoration"
    );
}

/// The length prefix is why this holds: without it, `key || salt` for a
/// 3-byte key is the same byte string as a 2-byte key whose salt happens
/// to begin with that third byte, and one key could be presented as
/// another.
#[test]
fn a_shorter_key_padded_with_salt_bytes_does_not_collide() {
    let a = answer_key_commitment_v2(&[1, 2, 3], &[9u8; 32]);

    let mut salt_b = [9u8; 32];
    salt_b[0] = 3;
    let b = answer_key_commitment_v2(&[1, 2], &salt_b);

    assert_ne!(hex(&a), hex(&b));
    assert_eq!(hex(&a), "bbd03172f6ac7ca3c059bcf7c7c8340cfcb7b2aa39ebab09e9b419f7ef7ecfdc");
    assert_eq!(hex(&b), "ab33d3dc4b1ccbc5ee7e4ee665332b31725123691f5e0ddcc5bdec09cd0b3e16");
}
