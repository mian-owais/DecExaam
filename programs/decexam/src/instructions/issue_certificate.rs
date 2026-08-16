use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::CertificateIssued;
use crate::state::*;

/// Authority issues a completion certificate for a scored candidate. The
/// certificate PDA is seeded on the candidate, so `init` alone makes
/// double-issuance for the same candidate impossible -- no extra check
/// needed, same pattern as `register_student`'s roll-number PDA.
pub fn handler(ctx: Context<IssueCertificate>) -> Result<()> {
    let submission = &ctx.accounts.submission;
    require!(submission.scored, DecExamError::NotScored);

    let test_session = &ctx.accounts.test_session;
    let certificate = &mut ctx.accounts.certificate;
    certificate.test_session = test_session.key();
    certificate.candidate = submission.candidate;
    certificate.score = submission.score;
    certificate.question_count = test_session.question_count;
    certificate.issued_at = Clock::get()?.unix_timestamp;
    certificate.bump = ctx.bumps.certificate;

    emit!(CertificateIssued {
        test_session: certificate.test_session,
        candidate: certificate.candidate,
        score: certificate.score,
        question_count: certificate.question_count,
        issued_at: certificate.issued_at,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct IssueCertificate<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    #[account(
        has_one = test_session,
    )]
    pub submission: Account<'info, CandidateSubmission>,

    #[account(
        init,
        payer = authority,
        space = 8 + Certificate::INIT_SPACE,
        seeds = [b"certificate", test_session.key().as_ref(), submission.candidate.as_ref()],
        bump
    )]
    pub certificate: Account<'info, Certificate>,

    pub system_program: Program<'info, System>,
}
