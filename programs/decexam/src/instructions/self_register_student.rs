use anchor_lang::prelude::*;
use solana_program::hash::hash; // SHA256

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
///
/// If the session was created with a non-zero `registration_secret_hash`,
/// the candidate must supply the matching passphrase (shared out-of-band by
/// the authority) -- otherwise anyone who finds the session's public
/// address could self-register. A zeroed commitment means the authority
/// opted out of the secret and registration stays open to anyone.
pub fn handler(
    ctx: Context<SelfRegisterStudent>,
    roll_number: u32,
    name: String,
    cnic_hash: [u8; 32],
    secret: String,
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
    require!(secret.len() <= MAX_SECRET_LEN, DecExamError::SecretTooLong);
    if test_session.registration_secret_hash != [0u8; 32] {
        let computed = hash(secret.as_bytes()).to_bytes();
        require!(
            computed == test_session.registration_secret_hash,
            DecExamError::InvalidRegistrationSecret
        );
    }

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
        space = 8 + StudentRegistration::INIT_SPACE,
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
