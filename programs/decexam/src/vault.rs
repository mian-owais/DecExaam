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
/// `submit_answer.rs`/`submit_test.rs` name this account directly as the
/// `payer` for `CandidateSubmission`'s `init_if_needed` -- Anchor signs
/// that CPI with this PDA's own seeds, so the vault pays the rent, not
/// the candidate. That is the whole point, and it is *not* equivalent to
/// having the candidate pay and refunding them afterward: Anchor's
/// `init_if_needed` CPI runs before any handler code executes, so a
/// candidate who could not front the full rent up front would fail right
/// there regardless of anything a handler does afterward. Making the
/// vault the payer means a candidate's own wallet only ever needs enough
/// for transaction fees -- never the account rent -- which is what
/// actually made a no-show's stuck funding large enough to be worth
/// reclaiming.
///
/// Consequence: `submit_answer`/`submit_test` now hard-depend on the
/// vault holding enough to cover rent for every candidate who might still
/// submit. The frontend registration flow funds it up front, sized for
/// the whole roster (see `RegisterStudents.tsx`/`BatchRegisterModal.tsx`),
/// precisely because there is no graceful per-candidate fallback if it
/// runs dry -- an underfunded vault means submissions fail until a
/// creator calls `fund_vault` again, not that candidates quietly fall
/// back to paying their own way.
pub const VAULT_SEED: &[u8] = b"vault";
