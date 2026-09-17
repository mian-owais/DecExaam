use anchor_lang::prelude::*;

/// One event per meaningful TestSession state transition, so an off-chain
/// listener (or the audit-log UI, see AuditLog.tsx) can reconstruct a
/// session's full history from transaction logs alone, instead of only
/// ever seeing its current on-chain snapshot. Every event carries
/// `test_session` and a `Clock`-sourced timestamp so it's self-contained --
/// no need to cross-reference the transaction's own blockTime.
#[event]
pub struct SessionInitialized {
    pub test_session: Pubkey,
    pub authority: Pubkey,
    pub name: String,
    pub question_count: u8,
    pub start_time: i64,
    pub duration_seconds: i64,
    pub questions_content_hash: [u8; 32],
    pub created_at: i64,
}

#[event]
pub struct SessionUnlocked {
    pub test_session: Pubkey,
    pub approvals_count: u8,
    pub threshold: u8,
    pub unlocked_at: i64,
}

#[event]
pub struct ContentKeyRevealed {
    pub test_session: Pubkey,
    pub revealed_at: i64,
}

#[event]
pub struct AnswerKeyRevealed {
    pub test_session: Pubkey,
    pub question_count: u8,
    pub revealed_at: i64,
}

/// The answer key was still unrevealed when the reveal window expired.
/// This event, not `TestSession.status`, is the durable record: the status
/// field is mutable and a later reveal moves it on to `Completed`, but the
/// emitted log stays in the ledger permanently and is what `AuditLog`
/// reconstructs from. Anyone can trigger it, so an authority cannot
/// suppress evidence of their own silence.
#[event]
pub struct RevealMissed {
    pub test_session: Pubkey,
    pub deadline: i64,
    pub marked_at: i64,
}

#[event]
pub struct CertificateIssued {
    pub test_session: Pubkey,
    pub candidate: Pubkey,
    pub score: u16,
    pub question_count: u8,
    pub issued_at: i64,
}

#[event]
pub struct StudentRegistered {
    pub test_session: Pubkey,
    pub roll_number: u32,
    pub self_registered: bool,
    pub registered_at: i64,
}

#[event]
pub struct StudentRemoved {
    pub test_session: Pubkey,
    pub roll_number: u32,
    pub removed_at: i64,
}

#[event]
pub struct SessionClosed {
    pub test_session: Pubkey,
    pub authority: Pubkey,
    pub closed_at: i64,
}

#[event]
pub struct VaultFunded {
    pub test_session: Pubkey,
    pub amount: u64,
    pub new_balance: u64,
}

#[event]
pub struct VaultWithdrawn {
    pub test_session: Pubkey,
    pub amount: u64,
}
