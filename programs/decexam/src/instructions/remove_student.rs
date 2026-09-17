use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::StudentRemoved;
use crate::state::*;

/// Authority removes a student's registration (e.g. a mis-typed CNIC, a
/// student who never intended to sit this exam, or freeing up a roll number
/// after a self-registration mistake). Closes both the `StudentRegistration`
/// and its paired `CnicMarker`, refunding their rent to the authority --
/// after this, the roll number and the CNIC hash are both free to register
/// again. Does not touch `CandidateSubmission`/`Certificate`; those are
/// scoped to the exam itself and this instruction is about roster
/// membership, not exam results.
///
/// Consequence worth knowing, now that `submit_answer`/`submit_test`
/// require the registration account: removing a student mid-exam does not
/// just free a roll number, it immediately stops them answering -- their
/// next submission fails because the account no longer exists. Work
/// already locked in still scores, since `score_submission` reads the
/// submission and never the registration. That is the desired behaviour
/// for the cases this instruction exists for, but it is a sharper effect
/// than "tidy up the roster" implies, so do not call it on a live exam
/// without meaning it.
pub fn handler(ctx: Context<RemoveStudent>) -> Result<()> {
    // `close = authority` on `registration`/`cnic_marker` runs at the end of
    // the instruction (after this handler returns), so reading their data
    // here -- before that happens -- is safe.
    emit!(StudentRemoved {
        test_session: ctx.accounts.test_session.key(),
        roll_number: ctx.accounts.registration.roll_number,
        removed_at: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

#[derive(Accounts)]
#[instruction(roll_number: u32)]
pub struct RemoveStudent<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        has_one = authority @ DecExamError::UnauthorizedSigner,
    )]
    pub test_session: Account<'info, TestSession>,

    #[account(
        mut,
        close = authority,
        seeds = [b"roster", test_session.key().as_ref(), &roll_number.to_le_bytes()],
        bump = registration.bump,
    )]
    pub registration: Account<'info, StudentRegistration>,

    #[account(
        mut,
        close = authority,
        seeds = [b"cnic", test_session.key().as_ref(), registration.cnic_hash.as_ref()],
        bump = cnic_marker.bump,
    )]
    pub cnic_marker: Account<'info, CnicMarker>,
}
