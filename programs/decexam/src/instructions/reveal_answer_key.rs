use anchor_lang::prelude::*;
use solana_program::hash::hash; // SHA256

use crate::errors::DecExamError;
use crate::events::AnswerKeyRevealed;
use crate::state::*;

/// Authority reveals the accepted-answer table in one or more chunks after
/// the exam window has closed. Multi-sig only ever gates `unlock_session`
/// (see `unlock_session.rs`) -- every other action, including this one, is
/// the sole session authority's call, so no `reveal_approvals` threshold is
/// required here (`approve_reveal` still exists and is harmless to call,
/// it just no longer gates anything). Chunks must arrive strictly in order
/// (`start_index` must equal how many questions have been revealed so
/// far). Once the table is complete, the program independently recomputes
/// sha256(borsh(table) || salt) and rejects the reveal unless it matches
/// the commitment made at `initialize_test_session` -- proving the key was
/// fixed before the exam opened and was not altered after the fact. Most
/// exams (mostly MCQ/true-false, few long text answers) fit in a single
/// chunk; chunking exists so larger/text-heavy exams don't exceed Solana's
/// per-transaction size limit. The salt is persisted once verification
/// passes, so anyone can independently recompute and check the commitment
/// afterward without needing this specific transaction's call data.
pub fn handler(
    ctx: Context<RevealAnswerKey>,
    start_index: u8,
    chunk: Vec<QuestionAnswerKey>,
    salt: [u8; 32],
) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Ended,
        DecExamError::TestNotEnded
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

    test_session.revealed_answer_key.extend(chunk);

    if test_session.revealed_answer_key.len() == test_session.question_count as usize {
        let mut preimage: Vec<u8> = Vec::new();
        test_session.revealed_answer_key.serialize(&mut preimage)?;
        preimage.extend_from_slice(&salt);
        let computed = hash(&preimage).to_bytes();

        require!(
            computed == test_session.answer_key_commitment,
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
pub struct RevealAnswerKey<'info> {
    #[account(
        mut,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    pub authority: Signer<'info>,
}
