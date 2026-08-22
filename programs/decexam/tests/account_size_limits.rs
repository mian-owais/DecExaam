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
use decexam::state::{QuestionAnswerKey, MAX_QUESTIONS, MAX_SESSION_NAME_LEN, MAX_SIGNERS, MAX_URI_LEN};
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
