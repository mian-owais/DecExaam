use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::state::*;

/// A listed signer approves revealing the answer key.
///
/// The counterpart to `approve_unlock_v2`, and deliberately a separate
/// gate. Unlocking only opens the paper; revealing the key makes every
/// answer public and scoring mechanical, so it is the single most
/// sensitive action in the program. Approving one must never be mistaken
/// for consenting to the other, which is why the two bitmaps are distinct
/// fields rather than one counter.
///
/// This closes a gap rather than adding a feature: v1 shipped
/// `approve_reveal`, which recorded approvals into `reveal_approvals` that
/// nothing ever read, while `lib.rs` documented a threshold gate that did
/// not exist -- and that docstring is compiled into the IDL the browser
/// loads. The first cut of v2 dropped the instruction entirely. The error
/// this enforces (`RevealApprovalsNotMet`) was already defined and unused,
/// with exactly the right message.
///
/// Gated on `Ended` for the same reason v1 was: approving a reveal while
/// candidates are still writing is meaningless, and allowing it would let
/// a signer set be collected in advance so the key could be published the
/// instant the window shut.
pub fn handler(ctx: Context<ApproveRevealV2>) -> Result<()> {
    let signer = ctx.accounts.signer.key();
    let test_session = &mut ctx.accounts.test_session;

    // `Ended` already implies the key is still sealed, so there is no
    // separate `!key_revealed` check: `reveal_answer_key_v2` is the only
    // writer of `key_revealed`, and it sets `status = Completed` in the
    // same block, so `key_revealed && status == Ended` is unreachable. A
    // partially revealed key leaves the status on `Ended` and
    // `key_revealed` false, where further approvals are harmless.
    require!(
        test_session.status == TestStatus::Ended,
        DecExamError::TestNotEnded
    );

    // First match, as in `approve_unlock_v2` -- which is why
    // `initialize_test_session_v2` refuses a duplicate signer set.
    let index = test_session
        .signers
        .iter()
        .position(|s| *s == signer)
        .ok_or(DecExamError::UnauthorizedSigner)?;

    let bit = 1u8 << index;
    require!(
        test_session.reveal_approval_bitmap & bit == 0,
        DecExamError::AlreadyApproved
    );
    test_session.reveal_approval_bitmap |= bit;

    Ok(())
}

#[derive(Accounts)]
pub struct ApproveRevealV2<'info> {
    #[account(mut)]
    pub test_session: Account<'info, TestSessionV2>,

    pub signer: Signer<'info>,
}
