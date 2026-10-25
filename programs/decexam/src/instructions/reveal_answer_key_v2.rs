use anchor_lang::prelude::*;
use solana_program::hash::hash; // SHA256

use crate::errors::DecExamError;
use crate::events::AnswerKeyRevealed;
use crate::state::*;

/// Domain tag mixed into the v2 commitment.
///
/// v1 hashed `borsh(Vec<QuestionAnswerKey>) || salt`, so the account's
/// storage format *was* the commitment format. Flattening the key to
/// `Vec<u8>` changes those bytes, and a v1 client committing against a v2
/// session (or the reverse) would produce a commitment that can never be
/// matched -- leaving the exam permanently unscorable, with the mismatch
/// only surfacing at reveal, after everyone has sat the paper. The tag
/// makes the two formats impossible to confuse rather than merely
/// different, and `answerKey.ts` must mirror it exactly.
pub const ANSWER_KEY_V2_DOMAIN: &[u8] = b"DECEXAM_KEY_V2";

/// Reveals the answer key in chunks, verifying it against the commitment
/// once the last chunk lands.
pub fn handler(
    ctx: Context<RevealAnswerKeyV2>,
    start_index: u8,
    chunk: Vec<u8>,
    salt: [u8; 32],
) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Ended,
        DecExamError::TestNotEnded
    );
    // The reveal threshold, checked on every chunk rather than only the
    // first. Checking just the first would let a partially revealed key
    // sit there after an approval was withdrawn, and re-checking costs a
    // popcount on a byte already in memory.
    require!(
        test_session.reveal_approval_bitmap.count_ones() as u8 >= test_session.reveal_threshold,
        DecExamError::RevealApprovalsNotMet
    );
    require!(
        start_index as usize == test_session.revealed_answer_key.len(),
        DecExamError::InvalidChunk
    );
    require!(
        test_session.revealed_answer_key.len() + chunk.len()
            <= test_session.question_count as usize,
        DecExamError::TooManyAnswerKeyEntries
    );
    // 0xFF means "unanswered" in a submission. A key byte of 0xFF would
    // score every blank as correct, so it is refused outright rather than
    // special-cased in the scorer.
    require!(
        !chunk.iter().any(|b| *b == UNANSWERED),
        DecExamError::ReservedAnswerByte
    );

    test_session.revealed_answer_key.extend_from_slice(&chunk);

    if test_session.revealed_answer_key.len() == test_session.question_count as usize {
        let mut preimage: Vec<u8> = Vec::with_capacity(
            ANSWER_KEY_V2_DOMAIN.len() + 4 + test_session.revealed_answer_key.len() + 32,
        );
        preimage.extend_from_slice(ANSWER_KEY_V2_DOMAIN);
        // The length is committed too, so a key cannot be reinterpreted
        // as a shorter one padded with salt bytes.
        preimage.extend_from_slice(&(test_session.question_count as u32).to_le_bytes());
        preimage.extend_from_slice(&test_session.revealed_answer_key);
        preimage.extend_from_slice(&salt);

        require!(
            hash(&preimage).to_bytes() == test_session.answer_key_commitment,
            DecExamError::AnswerKeyMismatch
        );

        test_session.key_revealed = true;
        test_session.salt = salt;
        test_session.status = TestStatus::Completed;

        emit!(AnswerKeyRevealed {
            test_session: test_session.key(),
            question_count: test_session.question_count,
            revealed_at: Clock::get()?.unix_timestamp,
        });
    }

    Ok(())
}

#[derive(Accounts)]
pub struct RevealAnswerKeyV2<'info> {
    #[account(
        mut,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSessionV2>,

    pub authority: Signer<'info>,
}
