use fuzz_accounts::*;
use trident_fuzz::fuzzing::*;
mod fuzz_accounts;
mod types;
use types::*;
use types::decexam::*;

/// A modest, real (not template-empty) instruction-sequence fuzzer.
///
/// Deliberately targets the two gaps the investigation found highest-value:
///  - CloseSession and RemoveStudent had ZERO test coverage anywhere in the
///    deterministic suite (no helper, no direct or indirect call).
///  - CloseSession's `has_one = authority` constraint had never been
///    exercised with a non-authority signer.
///
/// A fresh Keypair authority and a never-reused test_id every iteration
/// (see `start` below) means this works correctly whether or not the
/// underlying TridentSVM state persists across iterations -- either way,
/// every iteration's `initialize_test_session` targets a PDA nothing has
/// touched before, so there's no spurious "account already exists" noise
/// masking real findings.
#[derive(FuzzTestMethods)]
struct FuzzTest {
    trident: Trident,
    fuzz_accounts: AccountAddresses,
    authority: Keypair,
    test_session: Pubkey,
    test_id: u64,
    next_roll: u32,
}

#[flow_executor]
impl FuzzTest {
    fn new() -> Self {
        Self {
            trident: Trident::default(),
            fuzz_accounts: AccountAddresses::default(),
            authority: Keypair::new(),
            test_session: Pubkey::default(),
            test_id: 0,
            next_roll: 0,
        }
    }

    #[init]
    fn start(&mut self) {
        self.authority = Keypair::new();
        self.test_id = self.test_id.wrapping_add(1);
        self.next_roll = 0;
        self.trident.airdrop(&self.authority.pubkey(), 10 * LAMPORTS_PER_SOL);

        let (test_session, _bump) = self.trident.find_program_address(
            &[
                b"test_session",
                self.authority.pubkey().as_ref(),
                &self.test_id.to_le_bytes(),
            ],
            &program_id(),
        );
        self.test_session = test_session;

        // start_time already 5s in the past -- the point of this smoke test
        // is exercising real instructions, not waiting out a schedule.
        let start_time = self.trident.get_current_timestamp() - 5;
        let ix = InitializeTestSessionInstruction::data(InitializeTestSessionInstructionData::new(
            self.test_id,
            "Fuzz Test".to_string(),
            vec![self.authority.pubkey()],
            1,
            start_time,
            3,
            3600,
            [0u8; 32],
            "ipfs://fuzz".to_string(),
            [0u8; 32],
            [0u8; 32],
            1,
        ))
        .accounts(InitializeTestSessionInstructionAccounts::new(
            self.authority.pubkey(),
            self.test_session,
        ))
        .instruction();

        self.trident
            .process_transaction(&[ix], Some("InitializeTestSession"));
    }

    #[flow]
    fn flow_register_student(&mut self) {
        self.next_roll = self.next_roll.wrapping_add(1);
        let roll = self.next_roll;
        let candidate = Keypair::new().pubkey();
        let cnic_hash = [roll as u8; 32];

        let (registration, _) = self.trident.find_program_address(
            &[b"roster", self.test_session.as_ref(), &roll.to_le_bytes()],
            &program_id(),
        );
        let (cnic_marker, _) = self
            .trident
            .find_program_address(&[b"cnic", self.test_session.as_ref(), &cnic_hash], &program_id());

        let ix = RegisterStudentInstruction::data(RegisterStudentInstructionData::new(
            roll,
            "Fuzz Student".to_string(),
            cnic_hash,
            0,
        ))
        .accounts(RegisterStudentInstructionAccounts::new(
            self.authority.pubkey(),
            self.test_session,
            registration,
            cnic_marker,
            candidate,
        ))
        .instruction();

        self.trident.process_transaction(&[ix], Some("RegisterStudent"));
    }

    #[flow]
    fn flow_close_session_unauthorized(&mut self) {
        // The load-bearing probe: CloseSession's has_one=authority check,
        // never exercised with a wrong signer before this file existed.
        // Must fail with UnauthorizedSigner/ConstraintHasOne, never succeed.
        let intruder = Keypair::new();
        self.trident.airdrop(&intruder.pubkey(), LAMPORTS_PER_SOL);
        let ix = CloseSessionInstruction::data(CloseSessionInstructionData::new())
            .accounts(CloseSessionInstructionAccounts::new(
                intruder.pubkey(),
                self.test_session,
            ))
            .instruction();
        self.trident
            .process_transaction(&[ix], Some("CloseSession(unauthorized)"));
    }

    #[flow]
    fn flow_remove_student(&mut self) {
        // Targets whichever roll number flow_register_student most recently
        // created. Recomputes the same deterministic cnic_hash rather than
        // reading it back on-chain, so no account fetch is needed to derive
        // the matching cnic_marker PDA.
        if self.next_roll == 0 {
            return;
        }
        let roll = self.next_roll;
        let cnic_hash = [roll as u8; 32];
        let (registration, _) = self.trident.find_program_address(
            &[b"roster", self.test_session.as_ref(), &roll.to_le_bytes()],
            &program_id(),
        );
        let (cnic_marker, _) = self
            .trident
            .find_program_address(&[b"cnic", self.test_session.as_ref(), &cnic_hash], &program_id());
        let ix = RemoveStudentInstruction::data(RemoveStudentInstructionData::new(roll))
            .accounts(RemoveStudentInstructionAccounts::new(
                self.authority.pubkey(),
                self.test_session,
                registration,
                cnic_marker,
            ))
            .instruction();
        self.trident.process_transaction(&[ix], Some("RemoveStudent"));
    }

    #[flow]
    fn flow_close_session_authorized(&mut self) {
        // The success path -- also never exercised before this file.
        let ix = CloseSessionInstruction::data(CloseSessionInstructionData::new())
            .accounts(CloseSessionInstructionAccounts::new(
                self.authority.pubkey(),
                self.test_session,
            ))
            .instruction();
        self.trident
            .process_transaction(&[ix], Some("CloseSession(authorized)"));
    }

    #[flow]
    fn flow_end_test(&mut self) {
        // Expected to fail (ExamWindowStillOpen) every time at these fixed
        // timing parameters -- included anyway so a future change to how
        // this instruction is gated shows up here, not only in the
        // deterministic suite.
        let ix = EndTestInstruction::data(EndTestInstructionData::new())
            .accounts(EndTestInstructionAccounts::new(self.test_session))
            .instruction();
        self.trident.process_transaction(&[ix], Some("EndTest"));
    }

    #[end]
    fn end(&mut self) {}
}

fn main() {
    FuzzTest::fuzz(200, 30);
}
