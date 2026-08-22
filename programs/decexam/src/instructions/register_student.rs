use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::StudentRegistered;
use crate::state::*;

/// Authority registers a student ahead of the exam, allotting them a
/// unique roll number. The PDA is seeded on `roll_number`, so `init` alone
/// enforces uniqueness -- a duplicate roll number simply fails to create,
/// no extra check needed. `cnic_hash` gets the same treatment via
/// `CnicMarker`, seeded on `(test_session, cnic_hash)` -- so the same
/// government ID can't register twice under different names/roll numbers
/// for this session, without the ID itself ever touching the chain.
pub fn handler(
    ctx: Context<RegisterStudent>,
    roll_number: u32,
    name: String,
    cnic_hash: [u8; 32],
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
    registration.cnic_hash = cnic_hash;
    registration.bump = ctx.bumps.registration;

    let cnic_marker = &mut ctx.accounts.cnic_marker;
    cnic_marker.test_session = test_session.key();
    cnic_marker.roll_number = roll_number;
    cnic_marker.bump = ctx.bumps.cnic_marker;

    emit!(StudentRegistered {
        test_session: test_session.key(),
        roll_number,
        self_registered: false,
        registered_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
#[instruction(roll_number: u32, name: String, cnic_hash: [u8; 32])]
pub struct RegisterStudent<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    // Sized to this student's actual name length, not MAX_STUDENT_NAME_LEN.
    #[account(
        init,
        payer = authority,
        space = StudentRegistration::space_for(name.len()),
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump
    )]
    pub registration: Account<'info, StudentRegistration>,

    #[account(
        init,
        payer = authority,
        space = 8 + CnicMarker::INIT_SPACE,
        seeds = [b"cnic", test_session.key().as_ref(), cnic_hash.as_ref()],
        bump
    )]
    pub cnic_marker: Account<'info, CnicMarker>,

    pub system_program: Program<'info, System>,
}
