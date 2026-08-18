#![allow(dead_code)] // shared by multiple test binaries; each uses only a subset

use anchor_lang::{
    prelude::Pubkey, system_program, AccountDeserialize, AnchorSerialize, InstructionData,
    ToAccountMetas,
};
use decexam::{
    errors::DecExamError,
    state::{Certificate, CandidateSubmission, QuestionAnswerKey, StudentRegistration, TestSession},
};
use litesvm::{types::TransactionResult, LiteSVM};
use solana_clock::Clock;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_program::{
    hash::hash,
    instruction::{Instruction, InstructionError},
};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use solana_transaction_error::TransactionError;

/// Everything needed to drive a `TestSession` through its lifecycle in
/// tests, plus the plaintext answer key table / salt so `reveal_key()` can
/// be called without the caller having to recompute the commitment.
pub struct TestCtx {
    pub svm: LiteSVM,
    pub program_id: Pubkey,
    pub authority: Keypair,
    pub signers: Vec<Keypair>,
    pub threshold: u8,
    pub test_session: Pubkey,
    pub question_count: u8,
    pub duration_seconds: i64,
    pub answer_key_table: Vec<QuestionAnswerKey>,
    pub salt: [u8; 32],
    pub answer_key_commitment: [u8; 32],
    pub content_key: [u8; 32],
    pub content_key_commitment: [u8; 32],
    pub registration_secret: String,
}

fn fresh_svm() -> LiteSVM {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(
        env!("CARGO_TARGET_TMPDIR"),
        "/../deploy/decexam.so"
    ));
    svm.add_program(decexam::id(), bytes).unwrap();
    svm
}

/// Builds, signs (payer + any extra signers, de-duplicated), and sends a
/// transaction containing `ixs`.
pub fn send(
    svm: &mut LiteSVM,
    payer: &Keypair,
    ixs: &[Instruction],
    extra_signers: &[&Keypair],
) -> TransactionResult {
    // Force a fresh blockhash on every send. Otherwise two consecutive
    // transactions with identical instructions/accounts (e.g. deliberately
    // repeating a call in an error-path test) produce an identical
    // signature and get rejected as a duplicate ("AlreadyProcessed") before
    // ever reaching program logic.
    svm.expire_blockhash();
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &blockhash);

    let mut signers: Vec<&Keypair> = vec![payer];
    for kp in extra_signers {
        if !signers.iter().any(|s| s.pubkey() == kp.pubkey()) {
            signers.push(kp);
        }
    }

    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &signers).unwrap();
    svm.send_transaction(tx)
}

/// Asserts a transaction failed with the given `DecExamError` custom program error.
pub fn assert_error(res: TransactionResult, expected: DecExamError) {
    let expected_code = expected as u32 + anchor_lang::error::ERROR_CODE_OFFSET;
    let failed = res.err().expect("expected transaction to fail, but it succeeded");
    match failed.err {
        TransactionError::InstructionError(_, InstructionError::Custom(code)) => {
            assert_eq!(
                code, expected_code,
                "wrong error code (expected {expected_code}, got {code})"
            );
        }
        other => panic!("expected custom program error {expected_code}, got {other:?}"),
    }
}

/// Builds a mixed-type answer key table: one accepted answer per question,
/// deliberately not sequential/trivial so scoring tests can't pass by
/// accident. Question 0 gets two accepted variants (like a fill-in-blank
/// accepting "colour"/"color") to exercise that path by default.
fn sample_answer_key_table(question_count: u8) -> Vec<QuestionAnswerKey> {
    (0..question_count)
        .map(|i| {
            let primary = vec![((i * 3 + 1) % 4) as u8];
            let accepted = if i == 0 {
                vec![primary, vec![9u8]]
            } else {
                vec![primary]
            };
            QuestionAnswerKey { accepted }
        })
        .collect()
}

pub fn commitment_hash(table: &[QuestionAnswerKey], salt: &[u8; 32]) -> [u8; 32] {
    let mut preimage: Vec<u8> = Vec::new();
    table.serialize(&mut preimage).unwrap();
    preimage.extend_from_slice(salt);
    hash(&preimage).to_bytes()
}

/// Sets up a fresh `TestSession` with `num_signers` authorized multi-sig
/// signers, `threshold` approvals required to unlock, `question_count`
/// questions, a shared exam window of `duration_seconds` once unlocked, and
/// a start_time `start_offset` seconds from "now" (can be negative to start
/// unlockable immediately once threshold is met).
pub fn new_session(
    num_signers: u8,
    threshold: u8,
    question_count: u8,
    duration_seconds: i64,
    start_offset: i64,
) -> TestCtx {
    new_session_with_answer_key(
        num_signers,
        threshold,
        question_count,
        duration_seconds,
        start_offset,
        sample_answer_key_table(question_count),
    )
}

/// Same as `new_session`, but with a caller-supplied answer key table
/// (question_count is inferred from the table's length) instead of the
/// default sample table -- for tests exercising specific answer content.
pub fn new_session_with_answer_key(
    num_signers: u8,
    threshold: u8,
    question_count: u8,
    duration_seconds: i64,
    start_offset: i64,
    answer_key_table: Vec<QuestionAnswerKey>,
) -> TestCtx {
    let mut svm = fresh_svm();
    let program_id = decexam::id();

    let authority = Keypair::new();
    svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();

    let signers: Vec<Keypair> = (0..num_signers)
        .map(|_| {
            let kp = Keypair::new();
            svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
            kp
        })
        .collect();

    let salt = [7u8; 32];
    let answer_key_commitment = commitment_hash(&answer_key_table, &salt);

    let content_key = [5u8; 32];
    let content_key_commitment = hash(&content_key).to_bytes();

    let test_id: u64 = 1;
    let (test_session, _bump) = Pubkey::find_program_address(
        &[
            b"test_session",
            authority.pubkey().as_ref(),
            &test_id.to_le_bytes(),
        ],
        &program_id,
    );

    let start_time = clock_now(&svm) + start_offset;

    let ix = Instruction::new_with_bytes(
        program_id,
        &decexam::instruction::InitializeTestSession {
            test_id,
            name: "mock test session".to_string(),
            signers: signers.iter().map(|s| s.pubkey()).collect(),
            threshold,
            start_time,
            question_count,
            duration_seconds,
            questions_content_hash: [1u8; 32],
            questions_uri: "mock://questions".to_string(),
            content_key_commitment,
            answer_key_commitment,
            registration_secret_hash: [0u8; 32],
        }
        .data(),
        decexam::accounts::InitializeTestSession {
            authority: authority.pubkey(),
            test_session,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    let res = send(&mut svm, &authority, &[ix], &[]);
    assert!(res.is_ok(), "initialize_test_session failed: {res:?}");

    TestCtx {
        svm,
        program_id,
        authority,
        signers,
        threshold,
        test_session,
        question_count,
        duration_seconds,
        answer_key_table,
        salt,
        answer_key_commitment,
        content_key,
        content_key_commitment,
        registration_secret: String::new(),
    }
}

/// Same as `new_session`, but sets a non-zero `registration_secret_hash` so
/// `self_register_student` requires `secret` to match. Everything else uses
/// the same defaults as `new_session`.
pub fn new_session_with_secret(
    num_signers: u8,
    threshold: u8,
    question_count: u8,
    duration_seconds: i64,
    start_offset: i64,
    secret: &str,
) -> TestCtx {
    let mut svm = fresh_svm();
    let program_id = decexam::id();

    let authority = Keypair::new();
    svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();

    let signers: Vec<Keypair> = (0..num_signers)
        .map(|_| {
            let kp = Keypair::new();
            svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
            kp
        })
        .collect();

    let answer_key_table = sample_answer_key_table(question_count);
    let salt = [7u8; 32];
    let answer_key_commitment = commitment_hash(&answer_key_table, &salt);

    let content_key = [5u8; 32];
    let content_key_commitment = hash(&content_key).to_bytes();
    let registration_secret_hash = hash(secret.as_bytes()).to_bytes();

    let test_id: u64 = 1;
    let (test_session, _bump) = Pubkey::find_program_address(
        &[
            b"test_session",
            authority.pubkey().as_ref(),
            &test_id.to_le_bytes(),
        ],
        &program_id,
    );

    let start_time = clock_now(&svm) + start_offset;

    let ix = Instruction::new_with_bytes(
        program_id,
        &decexam::instruction::InitializeTestSession {
            test_id,
            name: "mock test session".to_string(),
            signers: signers.iter().map(|s| s.pubkey()).collect(),
            threshold,
            start_time,
            question_count,
            duration_seconds,
            questions_content_hash: [1u8; 32],
            questions_uri: "mock://questions".to_string(),
            content_key_commitment,
            answer_key_commitment,
            registration_secret_hash,
        }
        .data(),
        decexam::accounts::InitializeTestSession {
            authority: authority.pubkey(),
            test_session,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    let res = send(&mut svm, &authority, &[ix], &[]);
    assert!(res.is_ok(), "initialize_test_session failed: {res:?}");

    TestCtx {
        svm,
        program_id,
        authority,
        signers,
        threshold,
        test_session,
        question_count,
        duration_seconds,
        answer_key_table,
        salt,
        answer_key_commitment,
        content_key,
        content_key_commitment,
        registration_secret: secret.to_string(),
    }
}

pub fn clock_now(svm: &LiteSVM) -> i64 {
    svm.get_sysvar::<Clock>().unix_timestamp
}

/// Attempts `initialize_test_session` with deliberately invalid
/// `threshold`/`question_count` values, returning the raw result instead
/// of asserting success (unlike `new_session`), so callers can assert on
/// the expected validation error.
pub fn try_new_session_with_invalid_params(threshold: u8, question_count: u8) -> TransactionResult {
    let mut svm = fresh_svm();
    let program_id = decexam::id();

    let authority = Keypair::new();
    svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();

    let signer = Keypair::new();
    svm.airdrop(&signer.pubkey(), 10_000_000_000).unwrap();

    let test_id: u64 = 1;
    let (test_session, _bump) = Pubkey::find_program_address(
        &[
            b"test_session",
            authority.pubkey().as_ref(),
            &test_id.to_le_bytes(),
        ],
        &program_id,
    );

    let ix = Instruction::new_with_bytes(
        program_id,
        &decexam::instruction::InitializeTestSession {
            test_id,
            name: "mock test session".to_string(),
            signers: vec![signer.pubkey()],
            threshold,
            start_time: clock_now(&svm),
            question_count,
            duration_seconds: 3600,
            questions_content_hash: [1u8; 32],
            questions_uri: "mock://questions".to_string(),
            content_key_commitment: [4u8; 32],
            answer_key_commitment: [2u8; 32],
            registration_secret_hash: [0u8; 32],
        }
        .data(),
        decexam::accounts::InitializeTestSession {
            authority: authority.pubkey(),
            test_session,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    send(&mut svm, &authority, &[ix], &[])
}

impl TestCtx {
    pub fn now(&self) -> i64 {
        clock_now(&self.svm)
    }

    pub fn warp_seconds(&mut self, seconds: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp += seconds;
        self.svm.set_sysvar(&clock);
    }

    pub fn session(&self) -> TestSession {
        let account = self.svm.get_account(&self.test_session).unwrap();
        let mut data: &[u8] = &account.data;
        TestSession::try_deserialize(&mut data).unwrap()
    }

    pub fn submission_pda(&self, candidate: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(
            &[
                b"submission",
                self.test_session.as_ref(),
                candidate.as_ref(),
            ],
            &self.program_id,
        )
        .0
    }

    pub fn submission(&self, candidate: &Pubkey) -> CandidateSubmission {
        let pda = self.submission_pda(candidate);
        let account = self.svm.get_account(&pda).unwrap();
        let mut data: &[u8] = &account.data;
        CandidateSubmission::try_deserialize(&mut data).unwrap()
    }

    /// Creates and funds a new candidate keypair.
    pub fn new_candidate(&mut self) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
        kp
    }

    pub fn approve(&mut self, signer_idx: usize) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ApproveUnlock {}.data(),
            decexam::accounts::ApproveUnlock {
                signer: self.signers[signer_idx].pubkey(),
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, &self.signers[signer_idx], &[ix], &[])
    }

    /// Same as `approve` but signed by an arbitrary keypair, for testing
    /// the authorized-signer check.
    pub fn approve_unlock_as(&mut self, signer: &Keypair) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ApproveUnlock {}.data(),
            decexam::accounts::ApproveUnlock {
                signer: signer.pubkey(),
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    pub fn approve_reveal(&mut self, signer_idx: usize) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ApproveReveal {}.data(),
            decexam::accounts::ApproveReveal {
                signer: self.signers[signer_idx].pubkey(),
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, &self.signers[signer_idx], &[ix], &[])
    }

    /// Same as `approve_reveal` but signed by an arbitrary keypair, for
    /// testing the authorized-signer check.
    pub fn approve_reveal_as(&mut self, signer: &Keypair) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ApproveReveal {}.data(),
            decexam::accounts::ApproveReveal {
                signer: signer.pubkey(),
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    /// Approves the answer-key reveal with the first `threshold` signers.
    /// Only meaningful once the session is `Ended` (same precondition
    /// `approve_reveal` itself enforces); best-effort callers should check
    /// the result if calling this directly outside of `reveal_key_chunk_as`.
    pub fn approve_reveal_fully(&mut self) {
        let threshold = self.threshold as usize;
        for idx in 0..threshold {
            let res = self.approve_reveal(idx);
            assert!(res.is_ok(), "approve_reveal failed: {res:?}");
        }
    }

    pub fn reveal_content_key_as(&mut self, signer: &Keypair, content_key: [u8; 32]) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::RevealContentKey { content_key }.data(),
            decexam::accounts::RevealContentKey {
                test_session: self.test_session,
                authority: signer.pubkey(),
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    /// Reveals the content key this session was created with.
    pub fn reveal_content_key(&mut self) -> TransactionResult {
        let authority = self.authority.insecure_clone();
        let content_key = self.content_key;
        self.reveal_content_key_as(&authority, content_key)
    }

    pub fn roster_pda(&self, roll_number: u32) -> Pubkey {
        Pubkey::find_program_address(
            &[b"roster", self.test_session.as_ref(), &roll_number.to_le_bytes()],
            &self.program_id,
        )
        .0
    }

    /// Test-only CNIC hashing -- doesn't need to match the frontend's exact
    /// normalization scheme (the program treats the hash as opaque bytes
    /// either way), just needs to be deterministic per input string so
    /// "same CNIC" and "different CNIC" are distinguishable in tests.
    pub fn cnic_hash(cnic: &str) -> [u8; 32] {
        hash(cnic.as_bytes()).to_bytes()
    }

    pub fn cnic_marker_pda(&self, cnic: &str) -> Pubkey {
        Pubkey::find_program_address(
            &[b"cnic", self.test_session.as_ref(), &Self::cnic_hash(cnic)],
            &self.program_id,
        )
        .0
    }

    pub fn registration(&self, roll_number: u32) -> StudentRegistration {
        let pda = self.roster_pda(roll_number);
        let account = self.svm.get_account(&pda).unwrap();
        let mut data: &[u8] = &account.data;
        StudentRegistration::try_deserialize(&mut data).unwrap()
    }

    pub fn register_student(&mut self, roll_number: u32, name: &str, cnic: &str) -> TransactionResult {
        let authority = self.authority.insecure_clone();
        self.register_student_as(&authority, roll_number, name, cnic)
    }

    /// Same as `register_student` but signed by an arbitrary keypair, for
    /// testing the authority check.
    pub fn register_student_as(
        &mut self,
        signer: &Keypair,
        roll_number: u32,
        name: &str,
        cnic: &str,
    ) -> TransactionResult {
        let registration = self.roster_pda(roll_number);
        let cnic_hash = Self::cnic_hash(cnic);
        let cnic_marker = self.cnic_marker_pda(cnic);
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::RegisterStudent {
                roll_number,
                name: name.to_string(),
                cnic_hash,
            }
            .data(),
            decexam::accounts::RegisterStudent {
                authority: signer.pubkey(),
                test_session: self.test_session,
                registration,
                cnic_marker,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    /// Candidate self-registers, signed by their own keypair (the on-chain
    /// account doesn't require it to be roll-number-derived the way the
    /// frontend's `studentIdentity.ts` does -- any funded keypair works for
    /// test purposes). `secret` must match `registration_secret_hash` if the
    /// session was created with a non-zero one.
    pub fn self_register_student_as(
        &mut self,
        candidate: &Keypair,
        roll_number: u32,
        name: &str,
        cnic: &str,
        secret: &str,
    ) -> TransactionResult {
        let registration = self.roster_pda(roll_number);
        let cnic_hash = Self::cnic_hash(cnic);
        let cnic_marker = self.cnic_marker_pda(cnic);
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::SelfRegisterStudent {
                roll_number,
                name: name.to_string(),
                cnic_hash,
                secret: secret.to_string(),
            }
            .data(),
            decexam::accounts::SelfRegisterStudent {
                candidate: candidate.pubkey(),
                test_session: self.test_session,
                registration,
                cnic_marker,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, candidate, &[ix], &[])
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
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }

    /// `submit_answer` for `question_index` (0-indexed) as `candidate`,
    /// signed by that candidate.
    pub fn submit_answer(
        &mut self,
        candidate: &Keypair,
        question_index: u8,
        answer: Vec<u8>,
    ) -> TransactionResult {
        let submission = self.submission_pda(&candidate.pubkey());
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::SubmitAnswer {
                question_index,
                answer,
            }
            .data(),
            decexam::accounts::SubmitAnswer {
                candidate: candidate.pubkey(),
                test_session: self.test_session,
                submission,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, candidate, &[ix], &[])
    }

    pub fn submit_test(&mut self, candidate: &Keypair) -> TransactionResult {
        let submission = self.submission_pda(&candidate.pubkey());
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::SubmitTest {}.data(),
            decexam::accounts::SubmitTest {
                candidate: candidate.pubkey(),
                test_session: self.test_session,
                submission,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, candidate, &[ix], &[])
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
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }

    /// Reveals the entire answer key table in a single chunk, using the
    /// table/salt this session was created with.
    pub fn reveal_key(&mut self) -> TransactionResult {
        let table = self.answer_key_table.clone();
        let salt = self.salt;
        self.reveal_key_chunk(0, table, salt)
    }

    pub fn reveal_key_chunk(
        &mut self,
        start_index: u8,
        chunk: Vec<QuestionAnswerKey>,
        salt: [u8; 32],
    ) -> TransactionResult {
        let authority = self.authority.insecure_clone();
        self.reveal_key_chunk_as(&authority, start_index, chunk, salt)
    }

    /// Same as `reveal_key_chunk` but signed by an arbitrary keypair, for
    /// testing the authority check. Best-effort approves the reveal with
    /// `threshold` signers first (ignoring the result -- e.g. it's a no-op
    /// if the session isn't `Ended` yet, or if already approved), so every
    /// existing lifecycle test that calls this can keep exercising whatever
    /// check *it* cares about without needing its own explicit
    /// `approve_reveal_fully()` call. Tests that specifically want to
    /// exercise the `RevealApprovalsNotMet` gate should use
    /// `reveal_key_chunk_no_approve_as` instead.
    pub fn reveal_key_chunk_as(
        &mut self,
        signer: &Keypair,
        start_index: u8,
        chunk: Vec<QuestionAnswerKey>,
        salt: [u8; 32],
    ) -> TransactionResult {
        for idx in 0..self.threshold as usize {
            let _ = self.approve_reveal(idx);
        }
        self.reveal_key_chunk_no_approve_as(signer, start_index, chunk, salt)
    }

    /// Same as `reveal_key_chunk_as`, but without the best-effort
    /// auto-approval -- for tests exercising `RevealApprovalsNotMet` itself.
    pub fn reveal_key_chunk_no_approve_as(
        &mut self,
        signer: &Keypair,
        start_index: u8,
        chunk: Vec<QuestionAnswerKey>,
        salt: [u8; 32],
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::RevealAnswerKey {
                start_index,
                chunk,
                salt,
            }
            .data(),
            decexam::accounts::RevealAnswerKey {
                test_session: self.test_session,
                authority: signer.pubkey(),
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    pub fn score(&mut self, candidate: &Pubkey) -> TransactionResult {
        let submission = self.submission_pda(candidate);
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::ScoreSubmission {}.data(),
            decexam::accounts::ScoreSubmission {
                test_session: self.test_session,
                submission,
            }
            .to_account_metas(None),
        );
        let authority = self.authority.insecure_clone();
        send(&mut self.svm, &authority, &[ix], &[])
    }

    pub fn certificate_pda(&self, candidate: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(
            &[
                b"certificate",
                self.test_session.as_ref(),
                candidate.as_ref(),
            ],
            &self.program_id,
        )
        .0
    }

    pub fn certificate(&self, candidate: &Pubkey) -> Certificate {
        let pda = self.certificate_pda(candidate);
        let account = self.svm.get_account(&pda).unwrap();
        let mut data: &[u8] = &account.data;
        Certificate::try_deserialize(&mut data).unwrap()
    }

    pub fn issue_certificate(&mut self, candidate: &Pubkey) -> TransactionResult {
        let authority = self.authority.insecure_clone();
        self.issue_certificate_as(&authority, candidate)
    }

    /// Same as `issue_certificate` but signed by an arbitrary keypair, for
    /// testing the authority check.
    pub fn issue_certificate_as(
        &mut self,
        signer: &Keypair,
        candidate: &Pubkey,
    ) -> TransactionResult {
        let submission = self.submission_pda(candidate);
        let certificate = self.certificate_pda(candidate);
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::IssueCertificate {}.data(),
            decexam::accounts::IssueCertificate {
                authority: signer.pubkey(),
                test_session: self.test_session,
                submission,
                certificate,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    /// Drives the session from `Created` all the way to `Unlocked`,
    /// approving with the first `threshold` signers and warping past
    /// `start_time` if necessary.
    pub fn unlock_fully(&mut self) {
        let threshold = self.threshold as usize;
        for idx in 0..threshold {
            let res = self.approve(idx);
            assert!(res.is_ok(), "approve_unlock failed: {res:?}");
        }
        let start_time = self.session().start_time;
        if self.now() < start_time {
            self.warp_seconds(start_time - self.now() + 1);
        }
        let res = self.unlock();
        assert!(res.is_ok(), "unlock_session failed: {res:?}");
    }

    /// Warps the clock past the end of the shared exam window and ends the
    /// test (asserting success).
    pub fn end_test_after_window(&mut self) {
        self.warp_seconds(self.duration_seconds + 1);
        let res = self.end_test();
        assert!(res.is_ok(), "end_test failed: {res:?}");
    }
}
