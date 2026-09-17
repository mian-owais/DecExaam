use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::VaultWithdrawn;
use crate::state::*;
use crate::vault::VAULT_SEED;

/// Authority reclaims whatever is left in this session's funding vault --
/// the whole point of routing `CandidateSubmission` rent through a shared
/// pool instead of funding it into each candidate's own wallet: no-shows
/// and any surplus above what the exam actually consumed come back here
/// in one call, rather than being stuck per-student the way funding a
/// candidate's own wallet directly would leave it (see vault.rs).
///
/// Drains the full balance, not a computed "surplus" above some minimum:
/// a plain System-owned account with zero data has no rent-exemption
/// requirement of its own, so there is nothing that needs to stay behind.
/// Callable at any time and any number of times -- typically once, after
/// the exam has been scored and certificates issued, but nothing here
/// depends on the session's status.
pub fn handler(ctx: Context<WithdrawVaultSurplus>) -> Result<()> {
    let amount = ctx.accounts.vault.lamports();
    if amount > 0 {
        let session_key = ctx.accounts.test_session.key();
        let seeds: &[&[u8]] = &[VAULT_SEED, session_key.as_ref(), &[ctx.bumps.vault]];
        anchor_lang::system_program::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.authority.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
    }

    emit!(VaultWithdrawn {
        test_session: ctx.accounts.test_session.key(),
        amount,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct WithdrawVaultSurplus<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    #[account(
        mut,
        seeds = [VAULT_SEED, test_session.key().as_ref()],
        bump
    )]
    pub vault: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}
