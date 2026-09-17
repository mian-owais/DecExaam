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
    /// Roll number assigned to each candidate created by
    /// `registered_candidate`. `submit_answer`/`submit_test` need it to
    /// derive the roster PDA those instructions now require, and threading
    /// a roll number through every call site would have been noise.
    pub candidate_rolls: std::collections::HashMap<Pubkey, u32>,
    /// Next roll number `registered_candidate` will hand out.
    pub next_roll: u32,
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
            // Widen to u32 before the multiply -- `i` is u8, and `i * 3`
            // alone overflows past i=85 (255/3), well within range at
            // MAX_QUESTIONS-scale (200) test sessions.
            let primary = vec![(((i as u32) * 3 + 1) % 4) as u8];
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

/// Mirrors the real client's `computeAnswerByteCap` (answerKey.ts): the
/// true longest accepted answer across the whole table, clamped to
/// `MAX_ANSWER_BYTES`. Test tables built here are all short (mcq-style
/// single bytes, or a handful of bytes for the fill-in-blank case), so this
/// naturally lands well under the ceiling, same as a real all-mcq session.
fn compute_answer_byte_cap(table: &[QuestionAnswerKey]) -> u8 {
    table
        .iter()
        .flat_map(|q| q.accepted.iter())
        .map(|a| a.len())
        .max()
        .unwrap_or(1)
        .max(1)
        .min(decexam::state::MAX_ANSWER_BYTES) as u8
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
    let answer_byte_cap = compute_answer_byte_cap(&answer_key_table);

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
            answer_byte_cap,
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
        candidate_rolls: std::collections::HashMap::new(),
        next_roll: 1,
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
            answer_byte_cap: 1,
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

    pub fn vault_pda(&self) -> Pubkey {
        Pubkey::find_program_address(&[b"vault", self.test_session.as_ref()], &self.program_id).0
    }

    pub fn vault_balance(&self) -> u64 {
        self.balance(&self.vault_pda())
    }

    pub fn balance(&self, pubkey: &Pubkey) -> u64 {
        self.svm.get_balance(pubkey).unwrap_or(0)
    }

    pub fn fund_vault(&mut self, amount: u64) -> TransactionResult {
        let authority = self.authority.insecure_clone();
        self.fund_vault_as(&authority, amount)
    }

    /// Same as `fund_vault` but signed by an arbitrary keypair, for testing the authority check.
    pub fn fund_vault_as(&mut self, signer: &Keypair, amount: u64) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::FundVault { amount }.data(),
            decexam::accounts::FundVault {
                authority: signer.pubkey(),
                test_session: self.test_session,
                vault: self.vault_pda(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    pub fn withdraw_vault_surplus(&mut self) -> TransactionResult {
        let authority = self.authority.insecure_clone();
        self.withdraw_vault_surplus_as(&authority)
    }

    /// Same as `withdraw_vault_surplus` but signed by an arbitrary keypair, for testing the authority check.
    pub fn withdraw_vault_surplus_as(&mut self, signer: &Keypair) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::WithdrawVaultSurplus {}.data(),
            decexam::accounts::WithdrawVaultSurplus {
                authority: signer.pubkey(),
                test_session: self.test_session,
                vault: self.vault_pda(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    pub fn submission(&self, candidate: &Pubkey) -> CandidateSubmission {
        let pda = self.submission_pda(candidate);
        let account = self.svm.get_account(&pda).unwrap();
        let mut data: &[u8] = &account.data;
        CandidateSubmission::try_deserialize(&mut data).unwrap()
    }

    /// Creates and funds a new candidate keypair.
    /// A funded keypair that is *not* on the roster. Correct for the
    /// impostor/outsider cases; a candidate that needs to actually answer
    /// wants `registered_candidate` instead, since `submit_answer` now
    /// requires a registration bound to the signer.
    pub fn new_candidate(&mut self) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
        kp
    }

    /// A funded keypair registered on the roster under an auto-assigned
    /// roll number, with that keypair recorded as the registration's
    /// `candidate`. This is the normal way to get a candidate who can
    /// submit.
    /// Registers a funded candidate AND tops up the session vault --
    /// `submit_answer`/`submit_test` pay `CandidateSubmission`'s rent from
    /// the vault directly (see vault.rs's `load_or_init_submission`), not
    /// from the candidate's own wallet, so any test whose candidate will
    /// actually submit needs the vault to hold enough. Mirrors what the
    /// real registration flow will do: fund the vault as part of
    /// registering, not leave it to chance. The top-up amount is generous
    /// relative to these tests' tiny question counts, not tied to any
    /// specific rent calculation.
    pub fn registered_candidate(&mut self) -> Keypair {
        let kp = self.new_candidate();
        let roll = self.next_roll;
        self.next_roll += 1;

        let authority = self.authority.insecure_clone();
        let res = self.register_student_as_with_funding(
            &authority,
            roll,
            &format!("Candidate {roll}"),
            &format!("cnic-{roll}"),
            kp.pubkey(),
            0,
        );
        assert!(res.is_ok(), "registering candidate {roll} failed: {res:?}");

        let fund_res = self.fund_vault(5_000_000);
        assert!(fund_res.is_ok(), "topping up vault for candidate {roll} failed: {fund_res:?}");

        self.candidate_rolls.insert(kp.pubkey(), roll);
        kp
    }

    /// Roster PDA for a candidate created by `registered_candidate`.
    /// Panics rather than guessing if the candidate was never registered --
    /// that mistake would otherwise surface as a confusing on-chain
    /// deserialization failure several frames away.
    pub fn registration_pda_for(&self, candidate: &Pubkey) -> Pubkey {
        let roll = self.candidate_rolls.get(candidate).unwrap_or_else(|| {
            panic!(
                "candidate {candidate} was never registered -- use registered_candidate() \
                 instead of new_candidate(), or call the *_with_registration variant to \
                 pass a roster account explicitly"
            )
        });
        self.roster_pda(*roll)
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
    /// testing the authority check. `fund_lamports: 0` here -- a fresh,
    /// throwaway candidate pubkey per call, since the on-chain instruction
    /// doesn't constrain or care what address it is, only that it's a
    /// System-owned account; see `register_student_with_funding` for a
    /// dedicated test of the CPI transfer itself.
    pub fn register_student_as(
        &mut self,
        signer: &Keypair,
        roll_number: u32,
        name: &str,
        cnic: &str,
    ) -> TransactionResult {
        self.register_student_as_with_funding(signer, roll_number, name, cnic, Keypair::new().pubkey(), 0)
    }

    /// Full-control version of `register_student_as`, for testing the
    /// funding CPI directly: caller picks the `candidate` pubkey and
    /// `fund_lamports` amount instead of the zero-funding default.
    pub fn register_student_as_with_funding(
        &mut self,
        signer: &Keypair,
        roll_number: u32,
        name: &str,
        cnic: &str,
        candidate: Pubkey,
        fund_lamports: u64,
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
                fund_lamports,
            }
            .data(),
            decexam::accounts::RegisterStudent {
                authority: signer.pubkey(),
                test_session: self.test_session,
                registration,
                cnic_marker,
                candidate,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, signer, &[ix], &[])
    }

    /// Candidate self-registers, signed by their own keypair (the on-chain
    /// account doesn't require it to be roll-number-derived the way the
    /// frontend's `studentIdentity.ts` does -- any funded keypair works for
    /// test purposes).
    pub fn self_register_student_as(
        &mut self,
        candidate: &Keypair,
        roll_number: u32,
        name: &str,
        cnic: &str,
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
        let registration = self.registration_pda_for(&candidate.pubkey());
        self.submit_answer_with_registration(candidate, registration, question_index, answer)
    }

    /// `submit_answer` with an explicitly chosen roster account, for the
    /// negative tests that need to pass someone else's registration (or a
    /// registration from another session).
    pub fn submit_answer_with_registration(
        &mut self,
        candidate: &Keypair,
        registration: Pubkey,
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
                registration,
                vault: self.vault_pda(),
                submission,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, candidate, &[ix], &[])
    }

    pub fn submit_test(&mut self, candidate: &Keypair) -> TransactionResult {
        let registration = self.registration_pda_for(&candidate.pubkey());
        self.submit_test_with_registration(candidate, registration)
    }

    /// See `submit_answer_with_registration`.
    pub fn submit_test_with_registration(
        &mut self,
        candidate: &Keypair,
        registration: Pubkey,
    ) -> TransactionResult {
        let submission = self.submission_pda(&candidate.pubkey());
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::SubmitTest {}.data(),
            decexam::accounts::SubmitTest {
                candidate: candidate.pubkey(),
                test_session: self.test_session,
                registration,
                vault: self.vault_pda(),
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
    /// testing the authority check. The approvals cast first are a genuine
    /// precondition: `reveal_answer_key` rejects every chunk until
    /// `threshold` signers have approved, so a test that wants to exercise
    /// anything *past* that gate has to clear it here. Use
    /// `reveal_key_chunk_no_approve_as` to test the gate itself.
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

    /// Same as `reveal_key_chunk_as`, but without incidentally also casting
    /// reveal approvals first.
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

    /// Signs with a freshly-funded stranger, never the authority. That is
    /// the property under test: `mark_reveal_missed` exists so the party
    /// whose silence it records cannot be the only one able to record it.
    pub fn mark_reveal_missed(&mut self) -> TransactionResult {
        let stranger = self.new_candidate();
        let ix = Instruction::new_with_bytes(
            self.program_id,
            &decexam::instruction::MarkRevealMissed {}.data(),
            decexam::accounts::MarkRevealMissed {
                test_session: self.test_session,
            }
            .to_account_metas(None),
        );
        send(&mut self.svm, &stranger, &[ix], &[])
    }

    /// Moves the clock just past `REVEAL_WINDOW_SECONDS` after the exam
    /// window closes. Assumes the caller has already ended the test, which
    /// itself warps to the end of the window.
    pub fn warp_past_reveal_deadline(&mut self) {
        self.warp_seconds(decexam::state::REVEAL_WINDOW_SECONDS + 1);
    }
}
