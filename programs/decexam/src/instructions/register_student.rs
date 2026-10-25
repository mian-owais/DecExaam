use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::StudentRegistered;
use crate::state::*;

/// Authority registers a student ahead of the exam, allotting them a
/// unique roll number. The PDA is seeded on `roll_number`, so `init` alone
/// enforces uniqueness -- a duplicate roll number simply fails to create,
/// no extra check needed.
///
/// A student is identified by `(test_session, roll_number)` and nothing
/// else -- the same pair the exam keypair has always been derived from.
/// An earlier version also took a hash of a government ID and created a
/// marker PDA to make that ID unique within the session; both are gone.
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
/// Ceiling on what one v1 student may be funded with, so a client bug or
/// a mistyped amount cannot drain the authority's wallet one registration
/// at a time. v1 had no bound at all: the app batches ten registrations
/// into a single wallet prompt that does not itemise per-student lamports,
/// so a compromised bundle could have emptied a creator's balance behind
/// one approval that looked ordinary.
///
/// Deliberately looser than v2's `MAX_STUDENT_FUND_LAMPORTS`
/// (10,000,000). A v1 student pays their own `CandidateSubmission` rent,
/// so their legitimate worst case is 12,753,680 lamports -- already over
/// v2's cap -- and the app currently passes a flat 60,000,000. Reusing
/// v2's figure here would reject every real v1 registration. 0.1 SOL
/// bounds the damage to a little above the largest honest amount while
/// leaving current behaviour untouched; the point is to make the loss
/// bounded, not tight.
pub const MAX_STUDENT_FUND_LAMPORTS_V1: u64 = 100_000_000;

pub fn handler(
    ctx: Context<RegisterStudent>,
    roll_number: u32,
    name: String,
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
    require!(
        fund_lamports <= MAX_STUDENT_FUND_LAMPORTS_V1,
        DecExamError::FundingTooLarge
    );

    let registration = &mut ctx.accounts.registration;
    registration.test_session = test_session.key();
    registration.roll_number = roll_number;
    registration.name = name;
    registration.bump = ctx.bumps.registration;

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
#[instruction(roll_number: u32, name: String)]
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

    /// The student's derived exam keypair (rollNumber.ts's
    /// deriveStudentKeypair) -- no on-chain state of its own, just a
    /// System-owned address that receives `fund_lamports`. Not a PDA of
    /// this program, so it can't be constrained by seeds here; the client
    /// is trusted to pass the right address the same way it's already
    /// trusted for `name`.
    #[account(mut)]
    pub candidate: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}
