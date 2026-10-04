use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::StudentRemoved;
use crate::state::*;

/// Authority removes a registration before the exam opens, freeing the
/// roll number and returning both accounts' rent.
///
/// Only while the session is still `Created`. After unlock the student
/// may have answered, and `submissions_count` is what `publish_results`
/// checks the results root against -- letting the count move once papers
/// exist would let an authority drop an inconvenient candidate and still
/// publish a root that looked complete.
pub fn handler(ctx: Context<RemoveStudentV2>, _roll_number: u32) -> Result<()> {
    let test_session = &ctx.accounts.test_session;
    require!(
        test_session.status == TestStatus::Created,
        DecExamError::RegistrationClosed
    );

    let roll_number = ctx.accounts.registration.roll_number;

    let test_session = &mut ctx.accounts.test_session;
    test_session.submissions_count = test_session.submissions_count.saturating_sub(1);

    emit!(StudentRemoved {
        test_session: test_session.key(),
        roll_number,
        removed_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
#[instruction(roll_number: u32)]
pub struct RemoveStudentV2<'info> {
    pub authority: Signer<'info>,

    /// Receives the rent from both closed accounts. Constrained to the
    /// address the session recorded, so removal cannot be used to route a
    /// sponsor's deposit to whoever signs.
    #[account(mut, address = test_session.rent_payer @ DecExamError::UnauthorizedSigner)]
    pub rent_payer: SystemAccount<'info>,

    #[account(
        mut,
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSessionV2>,

    #[account(
        mut,
        close = rent_payer,
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump = registration.bump,
    )]
    pub registration: Account<'info, StudentRegistration>,

    #[account(
        mut,
        close = rent_payer,
        has_one = test_session,
        constraint = submission.roll_number == roll_number @ DecExamError::WrongQuestionIndex,
        seeds = [b"submission2", test_session.key().as_ref(), submission.candidate.as_ref()],
        bump = submission.bump,
    )]
    pub submission: Account<'info, CandidateSubmissionV2>,
}
