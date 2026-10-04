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

/// One candidate's result, as it went into the tree.
///
/// Carries the whole leaf preimage, not a summary: these events are the
/// fallback for rebuilding a proof once `close_candidate` has removed
/// the submissions, so anything missing here is unrecoverable from
/// chain history. Emitted via CPI (see score_submission_v2) because ten
/// of them in one transaction would crowd the 10 KB program-log limit.
#[event]
pub struct ResultLeafAppended {
    pub test_session: Pubkey,
    pub leaf_index: u16,
    pub roll_number: u32,
    pub candidate: Pubkey,
    pub name: String,
    pub score: u8,
    pub question_count: u8,
    pub attempted: bool,
    pub time_taken: u16,
    pub answers: Vec<u8>,
    pub timestamps: Vec<u16>,
}

#[event]
pub struct ResultsPublished {
    pub test_session: Pubkey,
    pub results_root: [u8; 32],
    pub results_count: u16,
    pub published_at: i64,
}

#[event]
pub struct CandidateClosed {
    pub test_session: Pubkey,
    pub roll_number: u32,
    pub closed_at: i64,
}
