use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::StudentRegistered;
use crate::state::*;

/// Hard ceiling on what one student may be funded with, so a client bug
/// or a mistyped amount cannot drain a sponsor's treasury one
/// registration at a time. The real figure comes from
/// `studentFundingLamports` and is an order of magnitude below this.
pub const MAX_STUDENT_FUND_LAMPORTS: u64 = 10_000_000;

/// Registers a student and creates their submission account up front.
///
/// v1 created the submission lazily, on the student's first answer, with
/// `init_if_needed, payer = candidate` -- so every student's wallet had
/// to be funded with its rent before the exam, and an underfunded wallet
/// failed in the worst way available: the RPC accepts the transaction and
/// it is then simply never processed, which is indistinguishable from an
/// expiry, mid-exam, with no way to recover. Creating it here moves that
/// rent to the payer, leaves the student needing fees alone, and gives
/// the session an exact `submissions_count` that `publish_results` can
/// later require the results root to cover.
pub fn handler(
    ctx: Context<RegisterStudentV2>,
    roll_number: u32,
    name: String,
    fund_lamports: u64,
) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Created || test_session.status == TestStatus::Unlocked,
        DecExamError::RegistrationClosed
    );
    require!(name.len() <= MAX_STUDENT_NAME_LEN, DecExamError::NameTooLong);
    require!(
        fund_lamports <= MAX_STUDENT_FUND_LAMPORTS,
        DecExamError::FundingTooLarge
    );

    let registration = &mut ctx.accounts.registration;
    registration.test_session = test_session.key();
    registration.roll_number = roll_number;
    registration.name = name;
    registration.bump = ctx.bumps.registration;

    let question_count = test_session.question_count;
    let submission = &mut ctx.accounts.submission;
    submission.layout_version = 2;
    submission.candidate = ctx.accounts.candidate.key();
    submission.test_session = test_session.key();
    submission.roll_number = roll_number;
    // Both accounts were paid for by `payer`, which is the session's
    // recorded `rent_payer`, so one discriminant covers the pair.
    submission.rent_payer_kind = RentPayerKind::Sponsor;
    submission.answers = vec![UNANSWERED; question_count as usize];
    submission.timestamps = vec![0u16; question_count as usize];
    submission.locked = false;
    submission.score = 0;
    submission.scored = false;
    submission.bump = ctx.bumps.submission;

    if fund_lamports > 0 {
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.payer.to_account_info(),
                    to: ctx.accounts.candidate.to_account_info(),
                },
            ),
            fund_lamports,
        )?;
    }

    let test_session = &mut ctx.accounts.test_session;
    // Saturating rather than checked: `submissions_count` is a u16 and
    // MAX_QUESTIONS-sized exams cap out far below it, but a saturating
    // add can never panic a registration that is otherwise valid.
    test_session.submissions_count = test_session.submissions_count.saturating_add(1);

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
pub struct RegisterStudentV2<'info> {
    pub authority: Signer<'info>,

    /// Must be the address the session recorded at creation, so the rent
    /// these two accounts hold is refundable to exactly one known party.
    #[account(mut, address = test_session.rent_payer @ DecExamError::UnauthorizedSigner)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSessionV2>,

    /// Shares v1's `roster` seeds and layout -- the registration account
    /// did not need to change, and reusing it keeps roll-number lookups
    /// identical across both versions.
    #[account(
        init,
        payer = payer,
        space = StudentRegistration::space_for(name.len()),
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump
    )]
    pub registration: Account<'info, StudentRegistration>,

    #[account(
        init,
        payer = payer,
        space = CandidateSubmissionV2::space_for(test_session.question_count),
        seeds = [b"submission2", test_session.key().as_ref(), candidate.key().as_ref()],
        bump
    )]
    pub submission: Account<'info, CandidateSubmissionV2>,

    /// The student's derived exam keypair (rollNumber.ts's
    /// `deriveStudentKeypair`). Not a PDA of this program, so it cannot be
    /// constrained by seeds; the client is trusted to pass the right
    /// address, exactly as v1 already trusts it for `name`.
    #[account(mut)]
    pub candidate: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}
