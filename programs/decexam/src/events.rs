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
    /// Always `false` since `self_register_student` was removed (it
    /// refunded the creator for rent the student had paid). Kept rather
    /// than dropped: removing a field changes this event's serialized
    /// layout, and every `StudentRegistered` already written to chain
    /// history would then decode wrong. v2's self-service path sets a
    /// payer on the account itself instead of flagging it here.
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
