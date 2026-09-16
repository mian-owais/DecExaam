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
///
/// Also funds the student's derived exam keypair (`candidate` below) with
/// `fund_lamports`, straight from `authority`, in this same instruction --
/// folding what used to be a separate System Program transfer instruction
/// (see fundingConfig.ts/RegisterStudents.tsx) into this one, so
/// registering and funding a student is one instruction, not two. That
/// doubles how many students fit in a single batched transaction
/// (sendInBatches' default batchSize=10) compared to needing a
/// register-then-transfer pair per student. `fund_lamports = 0` is a valid,
/// harmless no-op transfer, for a caller that wants to register without
/// funding.
pub fn handler(
    ctx: Context<RegisterStudent>,
    roll_number: u32,
    name: String,
    cnic_hash: [u8; 32],
    fund_lamports: u64,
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
    // The account the authority funds below is also the identity bound to
    // this roll number -- these must be the same key, or the student would
    // be paid for and then unable to answer.
    registration.candidate = ctx.accounts.candidate.key();
    registration.roll_number = roll_number;
    registration.name = name;
    registration.cnic_hash = cnic_hash;
    registration.bump = ctx.bumps.registration;

    let cnic_marker = &mut ctx.accounts.cnic_marker;
    cnic_marker.test_session = test_session.key();
    cnic_marker.roll_number = roll_number;
    cnic_marker.bump = ctx.bumps.cnic_marker;

    if fund_lamports > 0 {
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.authority.to_account_info(),
                    to: ctx.accounts.candidate.to_account_info(),
                },
            ),
            fund_lamports,
        )?;
    }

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

    /// The student's derived exam keypair (rollNumber.ts's
    /// deriveStudentKeypair) -- no on-chain state of its own, just a
    /// System-owned address that receives `fund_lamports`. Not a PDA of
    /// this program, so it can't be constrained by seeds here; the client
    /// is trusted to pass the right address the same way it's already
    /// trusted for `name`/`cnic_hash`.
    #[account(mut)]
    pub candidate: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}
