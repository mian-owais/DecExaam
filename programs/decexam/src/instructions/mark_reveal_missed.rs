use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::RevealMissed as RevealMissedEvent;
use crate::state::*;

/// Permissionless: anyone can put on record that the answer key was still
/// unrevealed when the reveal window expired.
///
/// A commit-reveal scheme cannot force the holder of a secret to speak --
/// see the weakness described in Solana's own commit-reveal RFC, where a
/// party who dislikes the outcome simply declines to reveal. What a chain
/// *can* do is deny them silence: this instruction takes no signer at all
/// (same shape as `end_test`/`unlock_session`, where the conditions are the
/// gate), so the authority cannot suppress the record of their own delay,
/// and a candidate left unscored can produce it themselves.
///
/// Deliberately not terminal. `reveal_answer_key` still accepts a late key
/// from this state; the permanent artifact is the emitted event, not this
/// status field.
pub fn handler(ctx: Context<MarkRevealMissed>) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;

    // `Ended` alone is sufficient to prove the key is still unrevealed: a
    // completed reveal moves the session to `Completed` in the same
    // instruction that sets `key_revealed`, so the two can never disagree.
    // A separate `!key_revealed` guard here would be unreachable, and an
    // error variant that can never be thrown is the exact dead-code smell
    // this changeset exists to remove.
    require!(
        test_session.status == TestStatus::Ended,
        DecExamError::TestNotEnded
    );

    let now = Clock::get()?.unix_timestamp;
    let deadline = test_session.reveal_deadline();
    require!(now > deadline, DecExamError::RevealDeadlineNotPassed);

    test_session.status = TestStatus::RevealMissed;

    emit!(RevealMissedEvent {
        test_session: test_session.key(),
        deadline,
        marked_at: now,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct MarkRevealMissed<'info> {
    #[account(mut)]
    pub test_session: Account<'info, TestSession>,
}
