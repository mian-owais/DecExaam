use anchor_lang::prelude::*;
use anchor_lang::solana_program::system_program::ID as SYSTEM_PROGRAM_ID;

use crate::errors::DecExamError;
use crate::state::CandidateSubmission;

/// Seed prefix for a session's shared funding vault -- a plain
/// System-Program-owned PDA (no Anchor account data at all) that just
/// holds a lamport balance, seeded `[VAULT_SEED, test_session]`.
///
/// Exists to solve a real conflict between two goals: real account-bound
/// candidate keys (so a creator can no longer re-derive a student's
/// keypair to sweep back unused funds -- see rollNumber.ts's removed
/// `deriveStudentKeypair`) and not wanting the bulk of per-candidate
/// funding to become permanently unrecoverable dust whenever a student
/// never shows up.
///
/// `load_or_init_submission` below is what actually spends from this
/// vault, funding `CandidateSubmission`'s rent directly so a candidate's
/// own wallet never needs more than transaction fees. Two earlier designs
/// were tried and reverted before this one -- see the module-level
/// history in this file's git log (commit 401e468) and the doc comment
/// on `load_or_init_submission` for exactly why the obvious approaches
/// (reimburse after the fact; `#[account(init, payer = vault)]`) don't
/// work, as confirmed by tracing the actual generated code, not
/// assumption.
pub const VAULT_SEED: &[u8] = b"vault";

/// Loads `submission` if it already exists, or creates and
/// vault-funds it if not, returning either way a plain, not-yet-persisted
/// `CandidateSubmission` value for the caller to mutate. Call
/// `write_submission` once, at the end of the handler, on whichever value
/// this returns -- both branches converge there.
///
/// Deliberately bypasses Anchor's `#[account(init_if_needed, payer =
/// ...)]` sugar entirely, because that sugar cannot do what this needs.
/// Two things were tried first:
///
/// 1. `payer = candidate`, with a same-instruction reimbursement transfer
///    from the vault afterward. Doesn't work in principle, not just in
///    practice: `init_if_needed`'s create-account CPI is generated as
///    part of Anchor's account *validation* step, which runs before the
///    handler body executes at all. An underfunded candidate's CPI fails
///    right there -- no handler code, including a reimbursement, ever
///    gets a chance to run. This would only ever have refunded candidates
///    who could already afford the rent up front, which self-initiated
///    `sweepUnusedFunds` (studentIdentity.ts) already does today.
///
/// 2. `payer = vault` (a PDA) directly. This compiles, and was deployed
///    to devnet before failing live with `PrivilegeEscalation`. Tracing
///    `anchor-syn-1.1.2`'s actual `generate_create_account` codegen
///    (`codegen/accounts/constraints.rs`) confirms why: the macro's CPI
///    always signs with the *account being created*'s own seeds
///    (`with_signer(&[#seeds_with_nonce])`), never the payer's. When the
///    payer is *also* a PDA, the macro has no way to attach its required
///    signature -- a real, confirmed macro limitation, not a mistake in
///    how the accounts were declared.
///
/// The fix: `anchor_lang::system_program::create_account`
/// (`anchor-lang-1.1.2/src/system_program.rs`) is a thin, public wrapper
/// that forwards whatever `CpiContext::signer_seeds` it's given straight
/// into `invoke_signed` -- the single-signer restriction lives only in
/// the `#[account(init)]` macro's codegen, not in this underlying
/// function. Calling it directly, supplying *both* PDAs' seeds at once,
/// authorizes both as signers in one CPI. Everything else here
/// (`Discriminator::DISCRIMINATOR`, `AccountSerialize::try_serialize`,
/// `AccountDeserialize::try_deserialize`) is the same public trait
/// surface the `#[account]` macro itself is built on, called by hand
/// instead of generated.
#[allow(clippy::too_many_arguments)]
pub fn load_or_init_submission<'info>(
    submission_info: &AccountInfo<'info>,
    vault_info: &AccountInfo<'info>,
    system_program_info: &AccountInfo<'info>,
    program_id: &Pubkey,
    test_session_key: &Pubkey,
    candidate_key: &Pubkey,
    vault_bump: u8,
    submission_bump: u8,
    question_count: u8,
    answer_byte_cap: u8,
) -> Result<CandidateSubmission> {
    if submission_info.owner != &SYSTEM_PROGRAM_ID {
        // Already exists -- same discriminator-checked deserialize
        // `Account<'info, T>` would have done for us.
        return CandidateSubmission::try_deserialize(&mut &submission_info.try_borrow_data()?[..]);
    }

    let space = CandidateSubmission::space_for(question_count, answer_byte_cap);
    let lamports = Rent::get()?.minimum_balance(space);

    // A clear, purpose-built failure instead of a raw System Program
    // error surfacing to a candidate who has no way to act on it -- they
    // cannot fund the vault themselves; this is the creator's problem to
    // fix via `fund_vault`.
    require!(vault_info.lamports() >= lamports, DecExamError::VaultUnderfunded);

    let vault_seeds: &[&[u8]] = &[VAULT_SEED, test_session_key.as_ref(), &[vault_bump]];
    let submission_seeds: &[&[u8]] = &[
        b"submission",
        test_session_key.as_ref(),
        candidate_key.as_ref(),
        &[submission_bump],
    ];

    anchor_lang::system_program::create_account(
        CpiContext::new_with_signer(
            *system_program_info.key,
            anchor_lang::system_program::CreateAccount {
                from: vault_info.clone(),
                to: submission_info.clone(),
            },
            &[vault_seeds, submission_seeds],
        ),
        lamports,
        space as u64,
        program_id,
    )?;

    Ok(CandidateSubmission {
        candidate: *candidate_key,
        test_session: *test_session_key,
        answers: vec![Vec::new(); question_count as usize],
        timestamps: vec![0; question_count as usize],
        locked: false,
        score: 0,
        scored: false,
        bump: submission_bump,
    })
}

/// Writes `submission` back into `submission_info`'s data, discriminator
/// included -- call once, unconditionally, at the end of any handler that
/// called `load_or_init_submission`, regardless of which branch it took.
/// This is exactly what `Account<'info, T>`'s automatic exit machinery
/// does for a normal Anchor-typed account; `submission` is an
/// `UncheckedAccount` here specifically so that machinery does *not* run
/// automatically, since this account may not exist yet when Anchor's own
/// validation step would otherwise try it.
pub fn write_submission(submission_info: &AccountInfo, submission: &CandidateSubmission) -> Result<()> {
    let mut data = submission_info.try_borrow_mut_data()?;
    let mut writer: &mut [u8] = &mut data;
    submission.try_serialize(&mut writer)
}
