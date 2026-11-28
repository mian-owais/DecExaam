// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title IDecExam
/// @notice Types, events, errors and the external surface of DecExam.
/// @dev Ported from the Solana/Anchor program in `programs/decexam`. Names
///      follow the Rust source one-for-one (snake_case -> camelCase) so the
///      two can be read side by side. Anything that exists only because
///      the EVM needs it is marked "EVM adaptation".
interface IDecExam {
    /* ------------------------------------------------------------------ */
    /* Types                                                               */
    /* ------------------------------------------------------------------ */

    /// @dev Mirrors `state::TestStatus`. The numeric values match the Rust
    ///      enum's Borsh discriminants.
    enum TestStatus {
        Created,
        Unlocked,
        Ended,
        Completed
    }

    /// @dev Arguments of `initialize_test_session`, in the Rust order.
    ///      A struct only because thirteen positional arguments overflow
    ///      the EVM stack.
    struct SessionParams {
        uint64 testId;
        string name;
        address[] signers;
        uint8 threshold;
        uint8 revealThreshold;
        uint64 startTime;
        uint8 questionCount;
        uint64 durationSeconds;
        uint32 disputeWindowSeconds;
        bytes32 questionsContentHash;
        string questionsUri;
        bytes32 contentKeyCommitment;
        bytes32 answerKeyCommitment;
    }

    /// @dev Mirrors `submit_answers::AnswerEntry`. `answer == 0xFF` clears.
    struct AnswerEntry {
        uint8 questionIndex;
        uint8 answer;
    }

    /// @dev One row of `registerStudents`. `fundWei` is the EVM form of
    ///      `fund_lamports`.
    struct StudentInput {
        address candidate;
        uint32 rollNumber;
        string name;
        uint256 fundWei;
    }

    /// @dev Everything `TestSession` held, minus the Solana-only fields
    ///      (`layout_version`, `rent_payer`, `bump`). `exists` is false for
    ///      an id that was never created; `closed` is true once
    ///      `closeSession` has retired it.
    struct SessionView {
        bool exists;
        bool closed;
        bytes32 sessionId;
        uint64 testId;
        address authority;
        string name;
        address[] signers;
        uint8 threshold;
        uint8 approvalBitmap;
        uint8 revealThreshold;
        uint8 revealApprovalBitmap;
        uint64 startTime;
        bool isUnlocked;
        uint8 questionCount;
        uint64 durationSeconds;
        bytes32 questionsContentHash;
        string questionsUri;
        bytes32 contentKeyCommitment;
        bytes32 questionsDecryptionKey;
        bool contentKeyRevealed;
        bytes32 answerKeyCommitment;
        bytes revealedAnswerKey;
        bool keyRevealed;
        bytes32 salt;
        TestStatus status;
        uint32 disputeWindowSeconds;
        uint16 submissionsCount;
        uint16 resultsCount;
        bytes32 resultsRoot;
        uint64 resultsPublishedAt;
    }

    /// @dev `StudentRegistration` + `CandidateSubmission` for one student.
    struct CandidateView {
        bool exists;
        uint32 rollNumber;
        address candidate;
        string name;
        /// One byte per question, 0xFF = unanswered.
        bytes answers;
        /// Seconds since `startTime`, per question.
        uint16[] timestamps;
        bool locked;
        uint8 score;
        bool scored;
        /// Locked, or at least one answer recorded. Same rule the scorer uses.
        bool attempted;
    }

    /// @dev A roster row without the paper itself, for listing a class.
    struct RosterEntry {
        uint32 rollNumber;
        address candidate;
        string name;
        bool locked;
        uint8 score;
        bool scored;
        bool attempted;
    }

    /// @dev `ResultsAccumulator`.
    struct AccumulatorView {
        bool open;
        uint16 count;
        bytes32[16] frontier;
    }

    /* ------------------------------------------------------------------ */
    /* Events (one-for-one with events.rs; `testSession` is the sessionId) */
    /* ------------------------------------------------------------------ */

    event SessionInitialized(
        bytes32 indexed testSession,
        address indexed authority,
        string name,
        uint8 questionCount,
        uint64 startTime,
        uint64 durationSeconds,
        bytes32 questionsContentHash,
        uint64 createdAt
    );

    event SessionUnlocked(bytes32 indexed testSession, uint8 approvalsCount, uint8 threshold, uint64 unlockedAt);

    event ContentKeyRevealed(bytes32 indexed testSession, uint64 revealedAt);

    event AnswerKeyRevealed(bytes32 indexed testSession, uint8 questionCount, uint64 revealedAt);

    /// @dev `selfRegistered` is always false, as in the Rust program; kept
    ///      so the event has the same shape.
    event StudentRegistered(
        bytes32 indexed testSession,
        uint32 indexed rollNumber,
        bool selfRegistered,
        uint64 registeredAt
    );

    event StudentRemoved(bytes32 indexed testSession, uint32 indexed rollNumber, uint64 removedAt);

    event SessionClosed(bytes32 indexed testSession, address indexed authority, uint64 closedAt);

    /// @dev The whole leaf preimage. Once `closeCandidate` has deleted the
    ///      submission this event is the only on-chain copy, and the only
    ///      record of `leafIndex`.
    event ResultLeafAppended(
        bytes32 indexed testSession,
        uint16 leafIndex,
        uint32 indexed rollNumber,
        address indexed candidate,
        string name,
        uint8 score,
        uint8 questionCount,
        bool attempted,
        uint16 timeTaken,
        bytes answers,
        uint16[] timestamps
    );

    event ResultsPublished(
        bytes32 indexed testSession,
        bytes32 resultsRoot,
        uint16 resultsCount,
        uint64 publishedAt
    );

    event CandidateClosed(bytes32 indexed testSession, uint32 indexed rollNumber, uint64 closedAt);

    /* ------------------------------------------------------------------ */
    /* Errors: errors.rs, same names, same order                           */
    /* ------------------------------------------------------------------ */

    /// Question count must be greater than zero
    error InvalidQuestionCount();
    /// Too many signers or questions provided (exceeds program maximum)
    error TooManyItems();
    /// Threshold must be between 1 and the number of signers
    error InvalidThreshold();
    /// Signer is not authorized for this test session
    error UnauthorizedSigner();
    /// Signer has already approved this unlock
    error AlreadyApproved();
    /// Session is already unlocked
    error AlreadyUnlocked();
    /// Unlock conditions not yet met: need both signer threshold and start time
    error UnlockConditionsNotMet();
    /// Session must be unlocked before answers can be submitted
    error SessionNotUnlocked();
    /// The exam window has closed
    error ExamWindowClosed();
    /// The exam window has not closed yet
    error ExamWindowStillOpen();
    /// Submitted question index is out of range for this test
    error WrongQuestionIndex();
    /// This submission is already locked; no further answers can be submitted
    error SubmissionLocked();
    /// This submission has already been locked
    error AlreadyLocked();
    /// The test has not ended yet
    error TestNotEnded();
    /// Provided answer key does not match the committed hash
    error AnswerKeyMismatch();
    /// Answer key chunk starts at the wrong index
    error InvalidChunk();
    /// Answer key chunk would exceed the question count
    error TooManyAnswerKeyEntries();
    /// The answer key has not been fully revealed yet
    error KeyNotRevealed();
    /// This submission has already been scored
    error AlreadyScored();
    /// Student registration is closed once the test has ended
    error RegistrationClosed();
    /// Student name exceeds the maximum allowed length
    error NameTooLong();
    /// Session name exceeds the maximum allowed length
    error SessionNameTooLong();
    /// Session must be unlocked before the content key can be revealed
    error ContentKeyNotUnlocked();
    /// Content key has already been revealed
    error ContentKeyAlreadyRevealed();
    /// Provided content key does not match the committed hash
    error ContentKeyMismatch();
    /// Not enough signer approvals yet to reveal the answer key
    error RevealApprovalsNotMet();
    /// Exam duration must be positive and fit a u16 of seconds
    error InvalidDuration();
    /// Dispute window is outside the allowed range
    error InvalidDisputeWindow();
    /// Student funding exceeds the per-student cap
    error FundingTooLarge();
    /// 0xFF is reserved to mean 'unanswered' and cannot be an answer key byte
    error ReservedAnswerByte();
    /// Session still has registered candidates
    error SessionHasCandidates();
    /// Results have already been published for this session
    error ResultsAlreadyPublished();
    /// Results have not been published yet
    error ResultsNotPublished();
    /// Not every registered candidate has been scored
    error ResultsIncomplete();
    /// The dispute window has not closed yet
    error DisputeWindowOpen();
    /// The signer set contains a duplicate address
    error DuplicateSigner();

    /* ------------------------------------------------------------------ */
    /* Errors: EVM adaptations                                             */
    /* On Solana these were Anchor framework failures (account already in  */
    /* use, account not initialized, seeds mismatch), not program errors.  */
    /* ------------------------------------------------------------------ */

    /// A session already exists at this (authority, testId)
    error SessionAlreadyExists();
    /// This (authority, testId) was used by a session that has been closed
    error SessionIdRetired();
    /// No session exists with this id
    error SessionNotFound();
    /// This roll number is already registered in the session
    error RollNumberTaken();
    /// This candidate address is already registered in the session
    error CandidateAlreadyRegistered();
    /// No registration exists for this roll number / candidate
    error NotRegistered();
    /// The candidate address cannot be the zero address
    error InvalidCandidate();
    /// The results tree has already been opened for this session
    error ResultsAlreadyOpened();
    /// The results tree has not been opened yet
    error ResultsNotOpened();
    /// msg.value does not equal the total funding requested
    error FundingMismatch();
    /// Forwarding the funding to the candidate failed
    error FundingTransferFailed();

    /* ------------------------------------------------------------------ */
    /* Lifecycle (one function per Rust instruction)                       */
    /* ------------------------------------------------------------------ */

    function initializeTestSession(SessionParams calldata params) external returns (bytes32 sessionId);

    function approveUnlock(bytes32 sessionId) external;

    function approveReveal(bytes32 sessionId) external;

    function unlockSession(bytes32 sessionId) external;

    function closeSession(bytes32 sessionId) external;

    function registerStudent(
        bytes32 sessionId,
        address candidate,
        uint32 rollNumber,
        string calldata name
    ) external payable;

    function removeStudent(bytes32 sessionId, uint32 rollNumber) external;

    function endTest(bytes32 sessionId) external;

    function submitAnswers(bytes32 sessionId, AnswerEntry[] calldata entries) external;

    function submitTest(bytes32 sessionId) external;

    function revealContentKey(bytes32 sessionId, bytes32 contentKey) external;

    function revealAnswerKey(bytes32 sessionId, uint8 startIndex, bytes calldata chunk, bytes32 salt) external;

    function scoreSubmission(bytes32 sessionId, address candidate) external;

    function openResults(bytes32 sessionId) external;

    function publishResults(bytes32 sessionId) external;

    function closeCandidate(bytes32 sessionId, uint32 rollNumber) external;

    function extendDisputeWindow(bytes32 sessionId, uint32 newWindowSeconds) external;

    /* ------------------------------------------------------------------ */
    /* Batch wrappers (EVM adaptation: a Solana transaction carried        */
    /* several instructions; an EVM transaction carries one call)          */
    /* ------------------------------------------------------------------ */

    function registerStudents(bytes32 sessionId, StudentInput[] calldata students) external payable;

    function scoreSubmissions(bytes32 sessionId, address[] calldata candidates) external;

    function closeCandidates(bytes32 sessionId, uint32[] calldata rollNumbers) external;

    function multicall(bytes[] calldata data) external returns (bytes[] memory results);

    /* ------------------------------------------------------------------ */
    /* Views                                                               */
    /* ------------------------------------------------------------------ */

    function maxStudentFundWei() external view returns (uint256);

    function sessionIdOf(address authority, uint64 testId) external view returns (bytes32);

    function getSession(bytes32 sessionId) external view returns (SessionView memory);

    function sessionCount() external view returns (uint256);

    function getSessionIds(uint256 offset, uint256 limit) external view returns (bytes32[] memory);

    function getSessions(uint256 offset, uint256 limit) external view returns (SessionView[] memory);

    function sessionCountByAuthority(address authority) external view returns (uint256);

    function getSessionIdsByAuthority(
        address authority,
        uint256 offset,
        uint256 limit
    ) external view returns (bytes32[] memory);

    function rosterCount(bytes32 sessionId) external view returns (uint256);

    function getRoster(bytes32 sessionId, uint256 offset, uint256 limit) external view returns (RosterEntry[] memory);

    function getCandidateByRoll(bytes32 sessionId, uint32 rollNumber) external view returns (CandidateView memory);

    function getCandidate(bytes32 sessionId, address candidate) external view returns (CandidateView memory);

    function findRegistrations(
        uint32 rollNumber,
        uint256 offset,
        uint256 limit
    ) external view returns (bytes32[] memory sessionIds, string[] memory names);

    function getAccumulator(bytes32 sessionId) external view returns (AccumulatorView memory);

    function verifyResult(
        bytes32 sessionId,
        bytes32 leaf,
        uint256 index,
        bytes32[] calldata proof
    ) external view returns (bool);
}
