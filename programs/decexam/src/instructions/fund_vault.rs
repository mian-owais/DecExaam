use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::VaultFunded;
use crate::state::*;
use crate::vault::VAULT_SEED;

/// Authority tops up this session's shared funding vault, which
/// `submit_answer`/`submit_test` draw on to reimburse each candidate's
/// `CandidateSubmission` rent -- see vault.rs's own doc comment for why
/// this pool exists at all. Callable any number of times (e.g. fund a
/// starting estimate, top up later if the roster grows); `amount = 0` is
/// a harmless no-op, same convention as `register_student`'s
/// `fund_lamports`.
///
/// The vault itself is not an Anchor-typed account -- just a plain
/// System-owned PDA that holds a balance and nothing else, so this
/// instruction's only job is a signed transfer into it.
pub fn handler(ctx: Context<FundVault>, amount: u64) -> Result<()> {
    if amount > 0 {
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.authority.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            amount,
        )?;
    }

    emit!(VaultFunded {
        test_session: ctx.accounts.test_session.key(),
        amount,
        new_balance: ctx.accounts.vault.lamports(),
    });

    Ok(())
}

#[derive(Accounts)]
pub struct FundVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    /// No `init` -- a transfer to a not-yet-existing address is a normal,
    /// valid System Program operation and leaves it exactly like any
    /// other system-owned account holding a balance. Nothing here needs
    /// this account to already exist.
    #[account(
        mut,
        seeds = [VAULT_SEED, test_session.key().as_ref()],
        bump
    )]
    pub vault: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}
