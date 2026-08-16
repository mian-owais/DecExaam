use anchor_lang::prelude::*;
use solana_program::hash::hash; // SHA256

use crate::errors::DecExamError;
use crate::events::ContentKeyRevealed;
use crate::state::*;

/// Authority reveals the AES-256-GCM key needed to decrypt the question
/// paper, once the session is unlocked. Verified on-chain against
/// `content_key_commitment` made at `initialize_test_session`, the same
/// commit-reveal shape `reveal_answer_key` uses for the answer key. Kept as
/// its own authority-gated instruction rather than folded into the
/// permissionless `unlock_session` -- only the creator's own browser holds
/// the plaintext key (see paperKeyStore.ts), so only it can supply this
/// call, and unlike `unlock_session` there's no race to worry about since
/// this doesn't gate anyone else's ability to unlock.
pub fn handler(ctx: Context<RevealContentKey>, content_key: [u8; 32]) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    require!(
        test_session.is_unlocked,
        DecExamError::ContentKeyNotUnlocked
    );
    require!(
        !test_session.content_key_revealed,
        DecExamError::ContentKeyAlreadyRevealed
    );

    let computed = hash(&content_key).to_bytes();
    require!(
        computed == test_session.content_key_commitment,
        DecExamError::ContentKeyMismatch
    );

    test_session.questions_decryption_key = content_key;
    test_session.content_key_revealed = true;

    emit!(ContentKeyRevealed {
        test_session: test_session.key(),
        revealed_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct RevealContentKey<'info> {
    #[account(
        mut,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    pub authority: Signer<'info>,
}
