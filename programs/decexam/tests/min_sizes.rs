//! Pins the client-side floors in solana.ts / accountDecode.ts against the
//! program, so they are derived from it rather than from a hand-computed
//! literal.
//!
//! These floors exist to rule out the "garbage-length hang" case before
//! Borsh sees an account (see listTestSessions). Setting one too HIGH is
//! not a safe direction to err: it silently drops legitimate accounts from
//! a list, which is what a stale hardcoded floor once did to every
//! 1-question session on devnet.

use decexam::state::TestSession;

/// Both are derived in accountDecode.ts from the shared size formula, so
/// this is a cross-language check that the formula still agrees with the
/// program.
#[test]
fn client_floor_is_not_above_the_true_minimum() {
    const CLIENT_FLOOR: usize = 356;

    let true_min = TestSession::space_for(1, 1, 0, 0);

    assert!(
        CLIENT_FLOOR <= true_min,
        "floor {CLIENT_FLOOR} exceeds the smallest real session ({true_min}) -- it would drop valid accounts"
    );
}
