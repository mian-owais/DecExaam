use anchor_lang::prelude::*;

use crate::errors::DecExamError;
use crate::events::SessionInitialized;
use crate::state::*;

pub fn handler(
    ctx: Context<InitializeTestSession>,
    test_id: u64,
    name: String,
    signers: Vec<Pubkey>,
    threshold: u8,
    start_time: i64,
    question_count: u8,
    duration_seconds: i64,
    questions_content_hash: [u8; 32],
    questions_uri: String,
    content_key_commitment: [u8; 32],
    answer_key_commitment: [u8; 32],
    answer_byte_cap: u8,
) -> Result<()> {
    require!(
        name.len() <= MAX_SESSION_NAME_LEN,
        DecExamError::SessionNameTooLong
    );
    require!(signers.len() <= MAX_SIGNERS, DecExamError::TooManyItems);
    require!(
        threshold >= 1 && (threshold as usize) <= signers.len(),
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
        answer_byte_cap >= 1 && (answer_byte_cap as usize) <= MAX_ANSWER_BYTES,
        DecExamError::InvalidAnswerByteCap
    );

    let test_session = &mut ctx.accounts.test_session;
    test_session.authority = ctx.accounts.authority.key();
    test_session.name = name;
    test_session.signers = signers;
    test_session.threshold = threshold;
    test_session.approvals = Vec::new();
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
    test_session.reveal_approvals = Vec::new();
    test_session.status = TestStatus::Created;
    test_session.answer_byte_cap = answer_byte_cap;
    test_session.bump = ctx.bumps.test_session;

    // test_id only exists to let one authority derive many independent
    // TestSession PDAs; it is not stored on the account itself.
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
    start_time: i64,
    question_count: u8,
    duration_seconds: i64,
    questions_content_hash: [u8; 32],
    questions_uri: String,
    content_key_commitment: [u8; 32],
    answer_key_commitment: [u8; 32],
    answer_byte_cap: u8
)]
pub struct InitializeTestSession<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    // Sized to this session's actual signer count, question count,
    // answer-byte-cap, name and URI length -- not the `MAX_SIGNERS`/
    // `MAX_QUESTIONS`/`MAX_ANSWER_BYTES`/... ceilings `8 +
    // TestSession::INIT_SPACE` would reserve regardless of content. If any
    // of these instruction args exceed their caps, the `require!` checks in
    // the handler below still reject the whole transaction -- and since
    // `init` and the handler run in the same atomic transaction, an
    // oversized `init` here never leaves paid-for, allocated state behind:
    // a later `require!` failure rolls back this account creation too.
    #[account(
        init,
        payer = authority,
        space = TestSession::space_for(signers.len(), question_count, answer_byte_cap, name.len(), questions_uri.len()),
        seeds = [b"test_session", authority.key().as_ref(), &test_id.to_le_bytes()],
        bump
    )]
    pub test_session: Account<'info, TestSession>,

    pub system_program: Program<'info, System>,
}
