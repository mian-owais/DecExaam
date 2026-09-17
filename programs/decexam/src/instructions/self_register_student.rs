use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::StudentRegistered;
use crate::state::*;

/// Permissionless counterpart to `register_student`: a candidate registers
/// *themselves*, no wallet approval or authority signature involved on the
/// frontend (the candidate's transaction is signed by their own roll-number
/// -derived keypair, funded via faucet airdrop -- see `studentIdentity.ts`).
/// Same PDA-uniqueness tricks as `register_student` (duplicate roll number
/// or duplicate CNIC hash within a session simply fails to `init`), so the
/// on-chain guarantees are identical; the only difference is who signs and
/// pays.
pub fn handler(
    ctx: Context<SelfRegisterStudent>,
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
    // Self-registration, so the signer paying for the account is by
    // definition the candidate being registered.
    registration.candidate = ctx.accounts.candidate.key();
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
        self_registered: true,
        registered_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
#[instruction(roll_number: u32, name: String, cnic_hash: [u8; 32])]
pub struct SelfRegisterStudent<'info> {
    #[account(mut)]
    pub candidate: Signer<'info>,

    pub test_session: Account<'info, TestSession>,

    #[account(
        init,
        payer = candidate,
        // Exact-sized like register_student.rs, rather than reserving
        // MAX_STUDENT_NAME_LEN for every self-registering student. The
        // student pays for this account themselves here, so the saving
        // lands on them.
        space = StudentRegistration::space_for(name.len()),
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump
    )]
    pub registration: Account<'info, StudentRegistration>,

    #[account(
        init,
        payer = candidate,
        space = 8 + CnicMarker::INIT_SPACE,
        seeds = [b"cnic", test_session.key().as_ref(), cnic_hash.as_ref()],
        bump
    )]
    pub cnic_marker: Account<'info, CnicMarker>,

    pub system_program: Program<'info, System>,
}
