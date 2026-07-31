use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// Authority registers a student ahead of the exam, allotting them a
/// unique roll number. The PDA is seeded on `roll_number`, so `init` alone
/// enforces uniqueness -- a duplicate roll number simply fails to create,
/// no extra check needed.
pub fn handler(ctx: Context<RegisterStudent>, roll_number: u32, name: String) -> Result<()> {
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
    Ok(())
}

#[derive(Accounts)]
#[instruction(roll_number: u32)]
pub struct RegisterStudent<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    #[account(
        init,
        payer = authority,
        space = 8 + StudentRegistration::INIT_SPACE,
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump
    )]
    pub registration: Account<'info, StudentRegistration>,

    pub system_program: Program<'info, System>,
}
