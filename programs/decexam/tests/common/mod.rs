#![allow(dead_code)] // shared by the v2 test binaries; each uses a subset

//! Shared test harness: a LiteSVM context with a session, a roster and
//! helpers for every instruction.

use anchor_lang::{prelude::Pubkey, system_program, AccountDeserialize, InstructionData, ToAccountMetas};
use decexam::{
    instructions::submit_answers::AnswerEntry,
    merkle,
    state::{
        CandidateSubmission, ResultsAccumulator, StudentRegistration, TestSession,
        MIN_DISPUTE_WINDOW_SECONDS,
    },
};
use decexam::errors::DecExamError;
use solana_transaction_error::TransactionError;
use solana_program::instruction::InstructionError;
use litesvm::{types::TransactionResult, LiteSVM};
use solana_clock::Clock;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_program::{hash::hash, instruction::Instruction};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

pub const ANSWER_KEY_V2_DOMAIN: &[u8] = b"DECEXAM_KEY_V2";

pub struct Ctx {
    pub svm: LiteSVM,
    pub program_id: Pubkey,
    /// Controls the test. Never pays.
    pub authority: Keypair,
    /// Pays for every account, and must receive every refund.
    pub payer: Keypair,
    pub signers: Vec<Keypair>,
    pub threshold: u8,
    pub reveal_threshold: u8,
    pub test_session: Pubkey,
    pub question_count: u8,
    pub duration_seconds: i64,
    pub answer_key: Vec<u8>,
    pub salt: [u8; 32],
    pub content_key: [u8; 32],
}

fn fresh_svm() -> LiteSVM {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/decexam.so"));
    svm.add_program(decexam::id(), bytes).unwrap();
    svm
}

pub fn send(
    svm: &mut LiteSVM,
    payer: &Keypair,
    ixs: &[Instruction],
    extra_signers: &[&Keypair],
) -> TransactionResult {
    // Force a fresh blockhash on every send, as the v1 helper does: two
    // consecutive transactions with identical instructions would
    // otherwise produce an identical signature and be rejected as a
    // duplicate before reaching program logic.
    svm.expire_blockhash();
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &blockhash);

    let mut signers: Vec<&Keypair> = vec![payer];
    for s in extra_signers {
        if !signers.iter().any(|k| k.pubkey() == s.pubkey()) {
            signers.push(s);
        }
    }

    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &signers).unwrap();
    svm.send_transaction(tx)
}

/// Lamports the fee payer spent on signatures for this transaction.
///
/// Read from the transaction rather than assumed: a refund test needs to
/// separate rent (which must come back) from fees (which never do), and
/// `register_student` carries two signatures because `payer` and
/// `authority` are deliberately different wallets.
/// Asserts a transaction failed with the given `DecExamError` custom program error.
pub fn assert_error(res: TransactionResult, expected: DecExamError) {
    let expected_code = expected as u32 + anchor_lang::error::ERROR_CODE_OFFSET;
    let failed = res.err().expect("expected transaction to fail, but it succeeded");
    match failed.err {
        TransactionError::InstructionError(_, InstructionError::Custom(code)) => {
            assert_eq!(code, expected_code, "wrong error code (expected {expected_code}, got {code})");
        }
        other => panic!("expected custom program error {expected_code}, got {other:?}"),
    }
}

pub fn fee_of(res: &TransactionResult) -> u64 {
    match res {
        Ok(meta) => meta.fee,
        Err(failed) => failed.meta.fee,
    }
}

pub fn clock_now(svm: &LiteSVM) -> i64 {
    svm.get_sysvar::<Clock>().unix_timestamp
}

/// The v2 commitment: domain tag, question count, the flat key, the salt.
/// Mirrors `reveal_answer_key`, and `answerKey.ts` must mirror both.
pub fn answer_key_commitment(key: &[u8], salt: &[u8; 32]) -> [u8; 32] {
    let mut preimage = Vec::new();
    preimage.extend_from_slice(ANSWER_KEY_V2_DOMAIN);
    preimage.extend_from_slice(&(key.len() as u32).to_le_bytes());
    preimage.extend_from_slice(key);
    preimage.extend_from_slice(salt);
    hash(&preimage).to_bytes()
}

/// Answer key with a distinct, never-0xFF byte per question.
pub fn sample_key(question_count: u8) -> Vec<u8> {
    (0..question_count).map(|i| i % 4).collect()
}

/// Attempts a v2 init with the given signer set and thresholds, returning
/// the raw result instead of asserting success.
///
/// Mirrors `common::try_new_session_with_invalid_params` for v1, and
/// exists for the same reason: a rejection test that merely catches a
/// panic passes on *any* panic. That is not hypothetical here -- a stale
/// `target/deploy/decexam.so` makes every init fail with
/// `InstructionDidNotDeserialize`, which would have made threshold
/// rejection tests pass while proving nothing.
pub fn try_new_session(
    signers: Vec<Pubkey>,
    threshold: u8,
    reveal_threshold: u8,
    question_count: u8,
) -> TransactionResult {
    let mut svm = fresh_svm();
    let program_id = decexam::id();

    let authority = Keypair::new();
    svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();
    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();

    let test_id: u64 = 1;
    let (test_session, _bump) = Pubkey::find_program_address(
        &[b"session", authority.pubkey().as_ref(), &test_id.to_le_bytes()],
        &program_id,
    );
    let start_time = clock_now(&svm);

    let ix = Instruction::new_with_bytes(
        program_id,
        &decexam::instruction::InitializeTestSession {
            test_id,
            name: "mock v2 session".to_string(),
            signers,
            threshold,
            reveal_threshold,
            start_time,
            question_count,
            duration_seconds: 3600,
            dispute_window_seconds: MIN_DISPUTE_WINDOW_SECONDS,
            questions_content_hash: [1u8; 32],
            questions_uri: "mock://questions".to_string(),
            content_key_commitment: [4u8; 32],
            answer_key_commitment: [2u8; 32],
        }
        .data(),
        decexam::accounts::InitializeTestSession {
            authority: authority.pubkey(),
            payer: payer.pubkey(),
            test_session,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    send(&mut svm, &payer, &[ix], &[&authority])
}

pub fn new_session(
    num_signers: u8,
    threshold: u8,
    question_count: u8,
    duration_seconds: i64,
    start_offset: i64,
) -> Ctx {
    new_session_with(
        num_signers,
        threshold,
        // Defaults to the unlock threshold so every existing test keeps
        // its old shape; `new_session_v2_reveal` sets it independently.
        threshold,
        question_count,
        duration_seconds,
        start_offset,
        MIN_DISPUTE_WINDOW_SECONDS,
        sample_key(question_count),
    )
}

pub fn new_session_with(
    num_signers: u8,
    threshold: u8,
    reveal_threshold: u8,
    question_count: u8,
    duration_seconds: i64,
    start_offset: i64,
    dispute_window_seconds: u32,
    answer_key: Vec<u8>,
) -> Ctx {
    let mut svm = fresh_svm();
    let program_id = decexam::id();

    let authority = Keypair::new();
    svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();
    // Funded separately so a refund landing on the wrong wallet is
    // visible as a balance change, not hidden inside one shared account.
    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();

    let signers: Vec<Keypair> = (0..num_signers)
        .map(|_| {
            let kp = Keypair::new();
            svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
            kp
        })
        .collect();

    let salt = [7u8; 32];
    let content_key = [5u8; 32];
    let test_id: u64 = 1;
    let (test_session, _bump) = Pubkey::find_program_address(
        &[b"session", authority.pubkey().as_ref(), &test_id.to_le_bytes()],
        &program_id,
    );
    let start_time = clock_now(&svm) + start_offset;

    let ix = Instruction::new_with_bytes(
        program_id,
        &decexam::instruction::InitializeTestSession {
            test_id,
            name: "mock v2 session".to_string(),
            signers: signers.iter().map(|s| s.pubkey()).collect(),
            threshold,
            reveal_threshold,
            start_time,
            question_count,
            duration_seconds,
            dispute_window_seconds,
            questions_content_hash: [1u8; 32],
            questions_uri: "mock://questions".to_string(),
            content_key_commitment: hash(&content_key).to_bytes(),
            answer_key_commitment: answer_key_commitment(&answer_key, &salt),
        }
        .data(),
        decexam::accounts::InitializeTestSession {
            authority: authority.pubkey(),
            payer: payer.pubkey(),
            test_session,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    let res = send(&mut svm, &payer, &[ix], &[&authority]);
    assert!(res.is_ok(), "initialize_test_session failed: {res:?}");

    Ctx {
        svm,
        program_id,
        authority,
        payer,
        signers,
        threshold,
        reveal_threshold,
        test_session,
        question_count,
        duration_seconds,
        answer_key,
        salt,
        content_key,
    }
}

impl Ctx {
    pub fn now(&self) -> i64 {
        clock_now(&self.svm)
    }

    pub fn warp_seconds(&mut self, seconds: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp += seconds;
        self.svm.set_sysvar::<Clock>(&clock);
    }

    pub fn balance(&self, key: &Pubkey) -> u64 {
        self.svm.get_balance(key).unwrap_or(0)
    }

    pub fn session(&self) -> TestSession {
        let acct = self.svm.get_account(&self.test_session).unwrap();
        TestSession::try_deserialize(&mut acct.data.as_slice()).unwrap()
    }

    pub fn roster_pda(&self, roll_number: u32) -> Pubkey {
        Pubkey::find_program_address(
            &[b"roster", self.test_session.as_ref(), &roll_number.to_le_bytes()],
            &self.program_id,
        )
        .0
    }

    pub fn submission_pda(&self, candidate: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(
            &[b"submission", self.test_session.as_ref(), candidate.as_ref()],
            &self.program_id,
        )
        .0
    }

    pub fn registration(&self, roll_number: u32) -> StudentRegistration {
        let acct = self.svm.get_account(&self.roster_pda(roll_number)).unwrap();
        StudentRegistration::try_deserialize(&mut acct.data.as_slice()).unwrap()
    }

    pub fn submission(&self, candidate: &Pubkey) -> CandidateSubmission {
        let acct = self.svm.get_account(&self.submission_pda(candidate)).unwrap();
        CandidateSubmission::try_deserialize(&mut acct.data.as_slice()).unwrap()
    }

    pub fn account_exists(&self, key: &Pubkey) -> bool {
        self.svm.get_account(key).map(|a| !a.data.is_empty()).unwrap_or(false)
    }

    pub fn new_candidate(&mut self) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 1_000_000_000).unwrap();
        kp
    }

    pub fn register(&mut self, candidate: &Pubkey, roll_number: u32, name: &str, fund: u64) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::RegisterStudent {
                roll_number,
                name: name.to_string(),
                fund_lamports: fund,
            }
            .data(),
            decexam::accounts::RegisterStudent {
                authority: self.authority.pubkey(),
                payer: self.payer.pubkey(),
                test_session: self.test_session,
                registration: self.roster_pda(roll_number),
                submission: self.submission_pda(candidate),
                candidate: *candidate,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &payer, &[ix], &[&authority])
    }

    pub fn remove_student(&mut self, candidate: &Pubkey, roll_number: u32) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::RemoveStudent { roll_number }.data(),
            decexam::accounts::RemoveStudent {
                authority: self.authority.pubkey(),
                rent_payer: self.payer.pubkey(),
                test_session: self.test_session,
                registration: self.roster_pda(roll_number),
                submission: self.submission_pda(candidate),
            }
            .to_account_metas(None),
        );
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }

    pub fn approve(&mut self, idx: usize) -> TransactionResult {
        let signer = self.signers[idx].insecure_clone();
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ApproveUnlock {}.data(),
            decexam::accounts::ApproveUnlock {
                test_session: self.test_session,
                signer: signer.pubkey(),
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, &signer, &[ix], &[])
    }

    pub fn approve_reveal(&mut self, idx: usize) -> TransactionResult {
        let signer = self.signers[idx].insecure_clone();
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ApproveReveal {}.data(),
            decexam::accounts::ApproveReveal {
                test_session: self.test_session,
                signer: signer.pubkey(),
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, &signer, &[ix], &[])
    }

    /// Collects exactly `reveal_threshold` reveal approvals, skipping any
    /// already recorded. Idempotent, so the reveal helpers below can call
    /// it unconditionally -- which is what keeps every pre-existing v2
    /// test working unchanged now that the reveal is gated.
    pub fn ensure_reveal_approved(&mut self) {
        for idx in 0..self.reveal_threshold as usize {
            let bit = 1u8 << idx;
            if self.session().reveal_approval_bitmap & bit == 0 {
                let res = self.approve_reveal(idx);
                assert!(res.is_ok(), "approve_reveal({idx}) failed: {res:?}");
            }
        }
    }

    pub fn unlock(&mut self) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::UnlockSession {}.data(),
            decexam::accounts::UnlockSession {
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        send(&mut self.svm, &payer, &[ix], &[])
    }

    pub fn reveal_content_key(&mut self) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::RevealContentKey {
                content_key: self.content_key,
            }
            .data(),
            decexam::accounts::RevealContentKey {
                test_session: self.test_session,
                authority: self.authority.pubkey(),
            }
            .to_account_metas(None),
        );
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }

    pub fn answer(&mut self, candidate: &Keypair, entries: Vec<AnswerEntry>) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::SubmitAnswers { entries }.data(),
            decexam::accounts::SubmitAnswers {
                candidate: candidate.pubkey(),
                test_session: self.test_session,
                submission: self.submission_pda(&candidate.pubkey()),
            }
            .to_account_metas(None),
        );
        let kp = candidate.insecure_clone();
        send(&mut self.svm, &kp, &[ix], &[])
    }

    pub fn submit_test(&mut self, candidate: &Keypair) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::SubmitTest {}.data(),
            decexam::accounts::SubmitTest {
                candidate: candidate.pubkey(),
                test_session: self.test_session,
                submission: self.submission_pda(&candidate.pubkey()),
            }
            .to_account_metas(None),
        );
        let kp = candidate.insecure_clone();
        send(&mut self.svm, &kp, &[ix], &[])
    }

    pub fn end_test(&mut self) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::EndTest {}.data(),
            decexam::accounts::EndTest {
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        send(&mut self.svm, &payer, &[ix], &[])
    }

    pub fn reveal_key(&mut self) -> TransactionResult {
        let key = self.answer_key.clone();
        self.reveal_key_chunk(0, key)
    }

    pub fn reveal_key_chunk(&mut self, start_index: u8, chunk: Vec<u8>) -> TransactionResult {
        self.ensure_reveal_approved();
        self.reveal_key_chunk_unapproved(start_index, chunk)
    }

    /// Reveals without collecting approvals first -- the only way to
    /// exercise the threshold gate itself.
    pub fn reveal_key_chunk_unapproved(
        &mut self,
        start_index: u8,
        chunk: Vec<u8>,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::RevealAnswerKey {
                start_index,
                chunk,
                salt: self.salt,
            }
            .data(),
            decexam::accounts::RevealAnswerKey {
                test_session: self.test_session,
                authority: self.authority.pubkey(),
            }
            .to_account_metas(None),
        );
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }

    pub fn results_pda(&self) -> Pubkey {
        Pubkey::find_program_address(&[b"results", self.test_session.as_ref()], &self.program_id).0
    }

    pub fn accumulator(&self) -> ResultsAccumulator {
        let acct = self.svm.get_account(&self.results_pda()).unwrap();
        ResultsAccumulator::try_deserialize(&mut acct.data.as_slice()).unwrap()
    }

    pub fn open_results(&mut self) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::OpenResults {}.data(),
            decexam::accounts::OpenResults {
                payer: self.payer.pubkey(),
                test_session: self.test_session,
                accumulator: self.results_pda(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        send(&mut self.svm, &payer, &[ix], &[])
    }

    pub fn score(&mut self, candidate: &Pubkey, roll_number: u32) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ScoreSubmission {}.data(),
            decexam::accounts::ScoreSubmission {
                test_session: self.test_session,
                submission: self.submission_pda(candidate),
                registration: self.roster_pda(roll_number),
                accumulator: self.results_pda(),
                event_authority: Pubkey::find_program_address(
                    &[b"__event_authority"],
                    &self.program_id,
                )
                .0,
                program: self.program_id,
            }
            .to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        send(&mut self.svm, &payer, &[ix], &[])
    }

    pub fn publish_results(&mut self) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::PublishResults {}.data(),
            decexam::accounts::PublishResults {
                rent_payer: self.payer.pubkey(),
                test_session: self.test_session,
                accumulator: self.results_pda(),
            }
            .to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        send(&mut self.svm, &payer, &[ix], &[])
    }

    /// Cranked by a third wallet on purpose: the refund must reach the
    /// payer regardless of who sends the transaction.
    pub fn close_candidate(&mut self, cranker: &Keypair, candidate: &Pubkey, roll_number: u32) -> TransactionResult {
        self.close_candidate_to(cranker, candidate, roll_number, self.payer.pubkey())
    }

    pub fn close_candidate_to(
        &mut self,
        cranker: &Keypair,
        candidate: &Pubkey,
        roll_number: u32,
        rent_payer: Pubkey,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::CloseCandidate { roll_number }.data(),
            decexam::accounts::CloseCandidate {
                cranker: cranker.pubkey(),
                rent_payer,
                test_session: self.test_session,
                registration: self.roster_pda(roll_number),
                submission: self.submission_pda(candidate),
            }
            .to_account_metas(None),
        );
        let kp = cranker.insecure_clone();
        send(&mut self.svm, &kp, &[ix], &[])
    }

/// Several closes in one transaction -- the batching the reclaim UI
    /// depends on, since a hundred students should cost ten transactions
    /// rather than a hundred.
    pub fn close_candidates_batch(
        &mut self,
        cranker: &Keypair,
        candidates: &[Keypair],
        rolls: &[u32],
    ) -> TransactionResult {
        let ixs: Vec<Instruction> = candidates
            .iter()
            .zip(rolls)
            .map(|(candidate, roll)| {
                Instruction::new_with_bytes(
                    self.program_id,
                    &decexam::instruction::CloseCandidate { roll_number: *roll }.data(),
                    decexam::accounts::CloseCandidate {
                        cranker: cranker.pubkey(),
                        rent_payer: self.payer.pubkey(),
                        test_session: self.test_session,
                        registration: self.roster_pda(*roll),
                        submission: self.submission_pda(&candidate.pubkey()),
                    }
                    .to_account_metas(None),
                )
            })
            .collect();
        let kp = cranker.insecure_clone();
        send(&mut self.svm, &kp, &ixs, &[])
    }

    pub fn extend_dispute_window(&mut self, seconds: u32) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ExtendDisputeWindow {
                new_window_seconds: seconds,
            }
            .data(),
            decexam::accounts::ExtendDisputeWindow {
                authority: self.authority.pubkey(),
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }

    /// The root the chain should hold, rebuilt from leaves the test
    /// computed itself -- the reference the on-chain tree is checked
    /// against.
    pub fn expected_root(&self, leaves: &[[u8; 32]]) -> [u8; 32] {
        let mut frontier = [[0u8; 32]; merkle::TREE_DEPTH];
        for (i, leaf) in leaves.iter().enumerate() {
            merkle::append(&mut frontier, i as u32, *leaf).unwrap();
        }
        merkle::published_root(&merkle::root(&frontier, leaves.len() as u32), leaves.len() as u16)
    }

    pub fn close_session(&mut self) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::CloseSession {}.data(),
            decexam::accounts::CloseSession {
                authority: self.authority.pubkey(),
                rent_payer: self.payer.pubkey(),
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }
}
