use anchor_lang::prelude::*;
use solana_program::hash::hash; // SHA256

use crate::errors::DecExamError;
use crate::events::ContentKeyRevealed;
use crate::state::*;

/// Publishes the key that decrypts the question paper, once the window is
/// open. Checked against the commitment fixed at creation, so the paper
/// students read is provably the paper that was sealed.
pub fn handler(ctx: Context<RevealContentKeyV2>, content_key: [u8; 32]) -> Result<()> {
    let test_session = &mut ctx.accounts.test_session;
    require!(test_session.is_unlocked, DecExamError::ContentKeyNotUnlocked);
    require!(
        !test_session.content_key_revealed,
        DecExamError::ContentKeyAlreadyRevealed
    );
    require!(
        hash(&content_key).to_bytes() == test_session.content_key_commitment,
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
pub struct RevealContentKeyV2<'info> {
    #[account(
        mut,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSessionV2>,

    pub authority: Signer<'info>,
}
