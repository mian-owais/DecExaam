use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::StudentRegistered;
use crate::state::*;

/// Permissionless counterpart to `register_student`: a candidate registers
/// *themselves*, no wallet approval or authority signature involved on the
/// frontend (the candidate's transaction is signed by their own roll-number
/// -derived keypair, funded via faucet airdrop -- see `studentIdentity.ts`).
/// Same PDA-uniqueness trick as `register_student` (a duplicate roll
/// number within a session simply fails to `init`), so the on-chain
/// guarantees are identical; the only difference is who signs and pays.
pub fn handler(
    ctx: Context<SelfRegisterStudent>,
    roll_number: u32,
    name: String,
) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Created || test_session.status == TestStatus::Unlocked,
        DecExamError::RegistrationClosed
    );
    require!(
        name.len() <= MAX_STUDENT_NAME_LEN,
        DecExamError::NameTooLong
    );

    let registration = &mut ctx.accounts.registration;
    registration.test_session = test_session.key();
    registration.roll_number = roll_number;
    registration.name = name;
    registration.bump = ctx.bumps.registration;

    emit!(StudentRegistered {
        test_session: test_session.key(),
        roll_number,
        self_registered: true,
        registered_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
#[instruction(roll_number: u32, name: String)]
pub struct SelfRegisterStudent<'info> {
    #[account(mut)]
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSession>,

    #[account(
        init,
        payer = candidate,
        space = 8 + StudentRegistration::INIT_SPACE,
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump
    )]
    pub registration: Account<'info, StudentRegistration>,

    pub system_program: Program<'info, System>,
}
