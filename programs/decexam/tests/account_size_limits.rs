//! `TestSession::init` creates the account via a CPI from this program to
//! the System Program (see initialize_test_session.rs). That CPI is bounded
//! by Solana's `MAX_PERMITTED_DATA_INCREASE` (10,240 bytes) -- a much
//! smaller, and easy to conflate, limit than the System Program's own
//! top-level `create_account` cap (`MAX_PERMITTED_DATA_LENGTH`, 10 MiB).
//! Sizing math alone doesn't reliably catch which one actually applies --
//! only running a real transaction through it does. This test drives an
//! actual `initialize_test_session` call, at the worst case this program
//! can ever produce (MAX_SIGNERS signers, a full-length session name and
//! URI, MAX_QUESTIONS questions), through LiteSVM, so raising any of those
//! constants past what the CPI limit allows fails the suite immediately
//! instead of only surfacing the first time someone actually creates a
//! session at the new worst case.
mod common;

use anchor_lang::{system_program, InstructionData, ToAccountMetas};
use decexam::state::{
    QuestionAnswerKey, MAX_ANSWER_BYTES, MAX_QUESTIONS, MAX_SESSION_NAME_LEN, MAX_SIGNERS, MAX_URI_LEN,
};
use litesvm::LiteSVM;
use solana_keypair::Keypair;
use solana_program::{hash::hash, instruction::Instruction};
use solana_signer::Signer;

fn try_init_worst_case(question_count: u8) -> litesvm::types::TransactionResult {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/decexam.so"));
    svm.add_program(decexam::id(), bytes).unwrap();

    let authority = Keypair::new();
    svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();

    let signers: Vec<_> = (0..MAX_SIGNERS).map(|_| Keypair::new().pubkey()).collect();

    let table: Vec<QuestionAnswerKey> = (0..question_count)
        .map(|_| QuestionAnswerKey { accepted: vec![vec![1u8]] })
        .collect();
    let salt = [7u8; 32];
    let mut preimage: Vec<u8> = Vec::new();
    anchor_lang::AnchorSerialize::serialize(&table, &mut preimage).unwrap();
    preimage.extend_from_slice(&salt);
    let answer_key_commitment = hash(&preimage).to_bytes();

    let test_id: u64 = 1;
    let (test_session, _bump) = anchor_lang::prelude::Pubkey::find_program_address(
        &[b"test_session", authority.pubkey().as_ref(), &test_id.to_le_bytes()],
        &decexam::id(),
    );

    let name = "x".repeat(MAX_SESSION_NAME_LEN);
    let uri = "0".repeat(MAX_URI_LEN);

    let ix = Instruction::new_with_bytes(
        decexam::id(),
        &decexam::instruction::InitializeTestSession {
            test_id,
            name,
            signers,
            threshold: 3,
            start_time: 0,
            question_count,
            duration_seconds: 3600,
            questions_content_hash: [1u8; 32],
            questions_uri: uri,
            content_key_commitment: [4u8; 32],
            answer_key_commitment,
            // The worst case only means anything at the answer-byte-cap
            // ceiling too -- a smaller cap (the common case post cost-
            // optimization) only ever shrinks `revealed_answer_key`,
            // never grows it.
            answer_byte_cap: MAX_ANSWER_BYTES as u8,
        }
        .data(),
        decexam::accounts::InitializeTestSession {
            authority: authority.pubkey(),
            test_session,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    common::send(&mut svm, &authority, &[ix], &[])
}

/// The one invariant that actually matters: today's `MAX_QUESTIONS` (and
/// `MAX_SIGNERS`/`MAX_SESSION_NAME_LEN`/`MAX_URI_LEN`), at their absolute
/// worst case together, must still fit through the CPI account-creation
/// limit. Reads the real constants rather than a hardcoded number, so this
/// re-verifies itself automatically whenever any of them changes.
#[test]
fn worst_case_test_session_init_fits_cpi_realloc_limit() {
    let res = try_init_worst_case(MAX_QUESTIONS as u8);
    assert!(
        res.is_ok(),
        "TestSession's worst case (MAX_SIGNERS signers, full-length name/URI, MAX_QUESTIONS={MAX_QUESTIONS} \
         questions) no longer fits Solana's 10,240-byte CPI account-creation limit: {res:?}"
    );
}

/// Same CPI-realloc-limit concern as above, but for `CandidateSubmission`
/// (the student-paid account `submit_answer`'s `init_if_needed` creates) at
/// its own worst case: MAX_QUESTIONS questions, each needing the full
/// MAX_ANSWER_BYTES (an answer_byte_cap this large only happens for a real
/// session if at least one question's accepted answer is itself
/// MAX_ANSWER_BYTES long -- built explicitly here rather than relying on
/// `common::new_session`'s short sample table, which would never exercise
/// this ceiling). No test previously exercised `CandidateSubmission::
/// space_for` at all.
#[test]
fn worst_case_candidate_submission_init_fits_cpi_realloc_limit() {
    let table: Vec<QuestionAnswerKey> = (0..MAX_QUESTIONS as u8)
        .map(|_| QuestionAnswerKey {
            accepted: vec![vec![1u8; MAX_ANSWER_BYTES]],
        })
        .collect();
    let mut ctx = common::new_session_with_answer_key(MAX_SIGNERS as u8, 1, MAX_QUESTIONS as u8, 3600, 0, table);
    assert_eq!(
        ctx.session().answer_byte_cap,
        MAX_ANSWER_BYTES as u8,
        "test setup didn't actually reach the answer-byte-cap ceiling"
    );

    ctx.unlock_fully();
    let candidate = ctx.registered_candidate();
    // registered_candidate()'s default vault top-up isn't sized for this
    // test's own worst case (MAX_QUESTIONS questions at MAX_ANSWER_BYTES
    // each) -- the vault, not the candidate, now pays this account's
    // rent, so it needs enough for the true ceiling being tested here.
    ctx.fund_vault(30_000_000).unwrap();
    let res = ctx.submit_answer(&candidate, 0, vec![1u8; MAX_ANSWER_BYTES]);
    assert!(
        res.is_ok(),
        "CandidateSubmission's worst case (MAX_QUESTIONS={MAX_QUESTIONS} questions, \
         MAX_ANSWER_BYTES={MAX_ANSWER_BYTES} answer-byte-cap) no longer fits Solana's \
         10,240-byte CPI account-creation limit: {res:?}"
    );
}
