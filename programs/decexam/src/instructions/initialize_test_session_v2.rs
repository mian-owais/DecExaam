use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::SessionInitialized;
use crate::state::*;

/// Creates a v2 session.
///
/// Two things differ from v1 beyond the layout. `payer` is a separate
/// signer from `authority`, so DecExam's relayer can fund a test the
/// creator controls, and the address that paid is recorded on the account
/// so every later close returns the rent to it rather than to whoever
/// happens to hold authority.
///
/// `duration_seconds` is also bounded here rather than left open. v2
/// stores per-question timestamps as `u16` seconds since `start_time`, so
/// an exam longer than `MAX_DURATION_SECONDS` could not record when its
/// last answers arrived. Rejecting it at creation is the only place that
/// check is cheap -- by submit time the session exists and the student is
/// mid-paper.
#[allow(clippy::too_many_arguments)]
pub fn handler(
    ctx: Context<InitializeTestSessionV2>,
    test_id: u64,
    name: String,
    signers: Vec<Pubkey>,
    threshold: u8,
    reveal_threshold: u8,
    start_time: i64,
    question_count: u8,
    duration_seconds: i64,
    dispute_window_seconds: u32,
    questions_content_hash: [u8; 32],
    questions_uri: String,
    content_key_commitment: [u8; 32],
    answer_key_commitment: [u8; 32],
) -> Result<()> {
    require!(
        name.len() <= MAX_SESSION_NAME_LEN,
        DecExamError::SessionNameTooLong
    );
    require!(signers.len() <= MAX_SIGNERS, DecExamError::TooManyItems);
    // Both bitmaps index `signers` by position and both resolve a signer
    // with `.position()`, which takes the first match. A repeated pubkey
    // can therefore only ever set one bit, so `[A, A, A]` with a
    // threshold of 3 is not weaker -- it is unreachable, and the session
    // can never unlock or reveal. Refused here, the one place it is still
    // fixable. O(n^2) over at most MAX_SIGNERS = 5.
    require!(
        !(0..signers.len()).any(|i| signers[i + 1..].contains(&signers[i])),
        DecExamError::DuplicateSigner
    );
    require!(
        threshold >= 1 && (threshold as usize) <= signers.len(),
        DecExamError::InvalidThreshold
    );
    // Same bounds as `threshold`, and bounded for the same reason: a
    // reveal threshold above the signer count could never be met, leaving
    // the paper unscorable after everyone had sat it.
    require!(
        reveal_threshold >= 1 && (reveal_threshold as usize) <= signers.len(),
        DecExamError::InvalidThreshold
    );
    require!(question_count > 0, DecExamError::InvalidQuestionCount);
    require!(
        (question_count as usize) <= MAX_QUESTIONS,
        DecExamError::TooManyItems
    );
    require!(
        questions_uri.len() <= MAX_URI_LEN,
        DecExamError::TooManyItems
    );
    require!(
        duration_seconds > 0 && duration_seconds <= MAX_DURATION_SECONDS,
        DecExamError::InvalidDuration
    );
    // The floor is what stops an authority publishing results and closing
    // every account a student would need to contest them in the same
    // minute; the ceiling stops anyone locking the payer's rent up for
    // years.
    require!(
        (MIN_DISPUTE_WINDOW_SECONDS..=MAX_DISPUTE_WINDOW_SECONDS).contains(&dispute_window_seconds),
        DecExamError::InvalidDisputeWindow
    );

    let test_session = &mut ctx.accounts.test_session;
    test_session.layout_version = 2;
    test_session.authority = ctx.accounts.authority.key();
    test_session.rent_payer = ctx.accounts.payer.key();
    test_session.name = name;
    test_session.signers = signers;
    test_session.threshold = threshold;
    test_session.approval_bitmap = 0;
    test_session.reveal_threshold = reveal_threshold;
    test_session.reveal_approval_bitmap = 0;
    test_session.start_time = start_time;
    test_session.is_unlocked = false;
    test_session.question_count = question_count;
    test_session.duration_seconds = duration_seconds;
    test_session.questions_content_hash = questions_content_hash;
    test_session.questions_uri = questions_uri;
    test_session.content_key_commitment = content_key_commitment;
    test_session.questions_decryption_key = [0u8; 32];
    test_session.content_key_revealed = false;
    test_session.answer_key_commitment = answer_key_commitment;
    test_session.revealed_answer_key = Vec::new();
    test_session.key_revealed = false;
    test_session.salt = [0u8; 32];
    test_session.status = TestStatus::Created;
    test_session.dispute_window_seconds = dispute_window_seconds;
    test_session.submissions_count = 0;
    test_session.results_count = 0;
    test_session.results_root = [0u8; 32];
    test_session.results_published_at = 0;
    test_session.bump = ctx.bumps.test_session;

    // test_id only exists to let one authority derive many independent
    // session PDAs; it is not stored on the account itself.
    let _ = test_id;

    emit!(SessionInitialized {
        test_session: test_session.key(),
        authority: test_session.authority,
        name: test_session.name.clone(),
        question_count: test_session.question_count,
        start_time: test_session.start_time,
        duration_seconds: test_session.duration_seconds,
        questions_content_hash: test_session.questions_content_hash,
        created_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
#[instruction(
    test_id: u64,
    name: String,
    signers: Vec<Pubkey>,
    threshold: u8,
    reveal_threshold: u8,
    start_time: i64,
    question_count: u8,
    duration_seconds: i64,
    dispute_window_seconds: u32,
    questions_content_hash: [u8; 32],
    questions_uri: String,
    content_key_commitment: [u8; 32],
    answer_key_commitment: [u8; 32]
)]
pub struct InitializeTestSessionV2<'info> {
    /// Controls the test. Signs, but never pays.
    pub authority: Signer<'info>,

    /// Pays for every account this session creates, and is refunded by
    /// every close. The same wallet as `authority` on an unsponsored
    /// test; DecExam's relayer on a sponsored one.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// Seeded on `authority`, not `payer`: the creator's address is what
    /// identifies their tests, and who paid must not change where a
    /// session lives.
    #[account(
        init,
        payer = payer,
        space = TestSessionV2::space_for(signers.len(), question_count, name.len(), questions_uri.len()),
        seeds = [b"session2", authority.key().as_ref(), &test_id.to_le_bytes()],
        bump
    )]
    pub test_session: Account<'info, TestSessionV2>,

    pub system_program: Program<'info, System>,
}
