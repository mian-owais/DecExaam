// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IDecExam} from "./interfaces/IDecExam.sol";
import {ResultsMerkle} from "./libraries/ResultsMerkle.sol";

/// @title DecExam
/// @notice Commit-reveal exams with on-chain scoring and a Merkle root of
///         results. A port of the Solana/Anchor program in
///         `programs/decexam`, one function per instruction.
///
/// @dev How the Solana design maps here:
///
///      - One contract holds every session, as one program held every PDA.
///        A session is addressed by `sessionId`, the analogue of the
///        `["session", authority, test_id]` PDA.
///      - "Account exists" was a PDA `init`; it is an explicit existence
///        check here, with its own custom error.
///      - `payer`/`rent_payer`/`RentPayerKind` are gone. The EVM has no
///        rent, so there is nothing to route back; the session's authority
///        is the one party that creates, registers and opens results.
///      - `fund_lamports` is `msg.value`, forwarded to the candidate so a
///        wallet-less student has gas.
///      - Closing an account is deleting storage.
///      - The contract is not upgradeable and has no owner.
contract DecExam is IDecExam {
    /* ------------------------------------------------------------------ */
    /* Constants (state.rs)                                                */
    /* ------------------------------------------------------------------ */

    uint256 public constant MAX_SIGNERS = 5;
    uint256 public constant MAX_QUESTIONS = 120;
    uint256 public constant MAX_URI_LEN = 200;
    uint256 public constant MAX_STUDENT_NAME_LEN = 64;
    uint256 public constant MAX_SESSION_NAME_LEN = 80;
    uint32 public constant MIN_DISPUTE_WINDOW_SECONDS = 24 * 60 * 60;
    uint32 public constant MAX_DISPUTE_WINDOW_SECONDS = 180 * 24 * 60 * 60;
    /// @dev Set by the u16 per-question timestamps (18h12m).
    uint64 public constant MAX_DURATION_SECONDS = type(uint16).max;
    /// @dev The "no answer recorded" sentinel.
    uint8 public constant UNANSWERED = 0xFF;
    uint256 public constant TREE_DEPTH = ResultsMerkle.TREE_DEPTH;

    /// @dev Domain tag of the answer-key commitment:
    ///      sha256("DECEXAM_KEY_V2" || u32le(question_count) || key || salt)
    bytes private constant ANSWER_KEY_V2_DOMAIN = "DECEXAM_KEY_V2";

    /// @notice Hard ceiling on what one student may be funded with, in wei.
    /// @dev The EVM form of `MAX_STUDENT_FUND_LAMPORTS`: it stops a client
    ///      bug or a mistyped amount draining the creator one registration
    ///      at a time. Fixed at deployment, not adjustable afterwards.
    uint256 public immutable maxStudentFundWei;

    /* ------------------------------------------------------------------ */
    /* Storage                                                             */
    /* ------------------------------------------------------------------ */

    struct Session {
        // slot 0
        address authority; // zero = no such session
        uint64 testId;
        TestStatus status;
        bool isUnlocked;
        bool contentKeyRevealed;
        bool keyRevealed;
        // slot 1
        uint64 startTime;
        uint64 durationSeconds;
        uint64 resultsPublishedAt;
        uint32 disputeWindowSeconds;
        uint16 submissionsCount;
        uint16 resultsCount;
        // slot 2
        uint8 threshold;
        uint8 approvalBitmap;
        uint8 revealThreshold;
        uint8 revealApprovalBitmap;
        uint8 questionCount;
        bytes32 questionsContentHash;
        bytes32 contentKeyCommitment;
        bytes32 questionsDecryptionKey;
        bytes32 answerKeyCommitment;
        bytes32 salt;
        bytes32 resultsRoot;
        string name;
        string questionsUri;
        address[] signers;
        bytes revealedAnswerKey;
    }

    /// @dev `StudentRegistration`, plus the candidate address: the Solana
    ///      client passed both accounts to every instruction, here the
    ///      roll number has to lead to the submission by itself.
    struct Registration {
        address candidate; // zero = roll number not registered
        uint32 rosterIndex; // position in `_rolls`, for O(1) removal
        string name;
    }

    /// @dev `CandidateSubmission`.
    ///
    ///      `answersInv` holds each answer XOR 0xFF, so a blank paper
    ///      (all 0xFF) is all zero bytes and costs no storage to create.
    ///      Every read goes through `_answersOf`, which undoes it; nothing
    ///      outside this contract ever sees the inverted form.
    ///
    ///      `timestampsLe` holds two bytes per question, little-endian,
    ///      which is exactly the form the results leaf hashes.
    struct Submission {
        bool exists;
        uint32 rollNumber;
        bool locked;
        uint8 score;
        bool scored;
        bytes answersInv;
        bytes timestampsLe;
    }

    /// @dev `ResultsAccumulator`.
    struct Accumulator {
        bool open;
        uint16 count;
        bytes32[16] frontier;
    }

    mapping(bytes32 sessionId => Session) private _sessions;
    /// @dev Ids whose session was closed. Never reusable: candidate records
    ///      left under a closed id must not attach to a new exam.
    mapping(bytes32 sessionId => bool) private _retired;
    mapping(bytes32 sessionId => mapping(uint32 rollNumber => Registration)) private _registrations;
    mapping(bytes32 sessionId => mapping(address candidate => Submission)) private _submissions;
    mapping(bytes32 sessionId => Accumulator) private _accumulators;

    /// @dev Enumeration, standing in for Solana's `getProgramAccounts`.
    bytes32[] private _sessionIds;
    mapping(address authority => bytes32[]) private _sessionIdsByAuthority;
    mapping(bytes32 sessionId => uint32[]) private _rolls;

    /* ------------------------------------------------------------------ */
    /* Construction                                                        */
    /* ------------------------------------------------------------------ */

    /// @param maxStudentFundWei_ per-student funding cap in wei
    ///        (0.05 AVAX in the shipped deployment config).
    constructor(uint256 maxStudentFundWei_) {
        maxStudentFundWei = maxStudentFundWei_;
    }

    /* ------------------------------------------------------------------ */
    /* Access                                                              */
    /* ------------------------------------------------------------------ */

    function _session(bytes32 sessionId) private view returns (Session storage s) {
        s = _sessions[sessionId];
        if (s.authority == address(0)) revert SessionNotFound();
    }

    /// @dev Anchor's `has_one = authority @ UnauthorizedSigner`.
    function _sessionAsAuthority(bytes32 sessionId) private view returns (Session storage s) {
        s = _session(sessionId);
        if (s.authority != msg.sender) revert UnauthorizedSigner();
    }

    /* ------------------------------------------------------------------ */
    /* initialize_test_session                                             */
    /* ------------------------------------------------------------------ */

    /// @notice Creates a session. The caller becomes its authority.
    /// @dev Two independent thresholds: `threshold` gates the unlock,
    ///      `revealThreshold` gates publishing the answer key. The signer
    ///      set must contain no duplicates, because approvals are a bitmap
    ///      indexed by position and a repeated address could only ever set
    ///      one bit, making a threshold unreachable.
    function initializeTestSession(SessionParams calldata p) external returns (bytes32 sessionId) {
        sessionId = sessionIdOf(msg.sender, p.testId);
        if (_sessions[sessionId].authority != address(0)) revert SessionAlreadyExists();
        if (_retired[sessionId]) revert SessionIdRetired();

        if (bytes(p.name).length > MAX_SESSION_NAME_LEN) revert SessionNameTooLong();
        uint256 n = p.signers.length;
        if (n > MAX_SIGNERS) revert TooManyItems();
        for (uint256 i = 0; i < n; ++i) {
            for (uint256 j = i + 1; j < n; ++j) {
                if (p.signers[i] == p.signers[j]) revert DuplicateSigner();
            }
        }
        if (p.threshold < 1 || p.threshold > n) revert InvalidThreshold();
        if (p.revealThreshold < 1 || p.revealThreshold > n) revert InvalidThreshold();
        if (p.questionCount == 0) revert InvalidQuestionCount();
        if (p.questionCount > MAX_QUESTIONS) revert TooManyItems();
        if (bytes(p.questionsUri).length > MAX_URI_LEN) revert TooManyItems();
        if (p.durationSeconds == 0 || p.durationSeconds > MAX_DURATION_SECONDS) revert InvalidDuration();
        if (
            p.disputeWindowSeconds < MIN_DISPUTE_WINDOW_SECONDS || p.disputeWindowSeconds > MAX_DISPUTE_WINDOW_SECONDS
        ) revert InvalidDisputeWindow();

        Session storage s = _sessions[sessionId];
        s.authority = msg.sender;
        s.testId = p.testId;
        s.name = p.name;
        s.signers = p.signers;
        s.threshold = p.threshold;
        s.revealThreshold = p.revealThreshold;
        s.startTime = p.startTime;
        s.questionCount = p.questionCount;
        s.durationSeconds = p.durationSeconds;
        s.questionsContentHash = p.questionsContentHash;
        s.questionsUri = p.questionsUri;
        s.contentKeyCommitment = p.contentKeyCommitment;
        s.answerKeyCommitment = p.answerKeyCommitment;
        s.status = TestStatus.Created;
        s.disputeWindowSeconds = p.disputeWindowSeconds;

        _sessionIds.push(sessionId);
        _sessionIdsByAuthority[msg.sender].push(sessionId);

        emit SessionInitialized(
            sessionId,
            msg.sender,
            p.name,
            p.questionCount,
            p.startTime,
            p.durationSeconds,
            p.questionsContentHash,
            uint64(block.timestamp)
        );
    }

    /* ------------------------------------------------------------------ */
    /* approve_unlock / approve_reveal / unlock_session                    */
    /* ------------------------------------------------------------------ */

    /// @notice A listed signer approves unlocking.
    function approveUnlock(bytes32 sessionId) external {
        Session storage s = _session(sessionId);
        if (s.isUnlocked) revert AlreadyUnlocked();
        uint8 bit = _signerBit(s);
        if (s.approvalBitmap & bit != 0) revert AlreadyApproved();
        s.approvalBitmap |= bit;
    }

    /// @notice A listed signer approves revealing the answer key, once the
    ///         exam has ended. Independent of `approveUnlock`.
    function approveReveal(bytes32 sessionId) external {
        Session storage s = _session(sessionId);
        if (s.status != TestStatus.Ended) revert TestNotEnded();
        uint8 bit = _signerBit(s);
        if (s.revealApprovalBitmap & bit != 0) revert AlreadyApproved();
        s.revealApprovalBitmap |= bit;
    }

    /// @notice Permissionless: opens the exam window once the threshold is
    ///         met and `startTime` has passed.
    function unlockSession(bytes32 sessionId) external {
        Session storage s = _session(sessionId);
        if (s.isUnlocked) revert AlreadyUnlocked();
        uint8 approvals = _popcount(s.approvalBitmap);
        if (approvals < s.threshold) revert UnlockConditionsNotMet();
        if (block.timestamp < s.startTime) revert UnlockConditionsNotMet();

        s.isUnlocked = true;
        s.status = TestStatus.Unlocked;

        emit SessionUnlocked(sessionId, approvals, s.threshold, uint64(block.timestamp));
    }

    /* ------------------------------------------------------------------ */
    /* close_session                                                       */
    /* ------------------------------------------------------------------ */

    /// @notice Closes a session. Allowed for an unused draft (still
    ///         Created, no students) or a finished exam whose dispute
    ///         window is over. The id can never be used again.
    /// @dev Does not touch candidate records that are still open:
    ///      `closeCandidate` needs the session, so reclaim them first.
    function closeSession(bytes32 sessionId) external {
        Session storage s = _sessionAsAuthority(sessionId);

        if (s.resultsPublishedAt > 0) {
            if (block.timestamp < uint256(s.resultsPublishedAt) + s.disputeWindowSeconds) revert DisputeWindowOpen();
        } else {
            if (s.status != TestStatus.Created) revert AlreadyUnlocked();
            if (s.submissionsCount != 0) revert SessionHasCandidates();
        }

        address authority = s.authority;
        delete _sessions[sessionId];
        _retired[sessionId] = true;

        emit SessionClosed(sessionId, authority, uint64(block.timestamp));
    }

    /* ------------------------------------------------------------------ */
    /* register_student / remove_student                                   */
    /* ------------------------------------------------------------------ */

    /// @notice Registers a student and creates their blank paper.
    ///         `msg.value` is forwarded to `candidate` so the student's
    ///         derived wallet can pay for gas.
    function registerStudent(
        bytes32 sessionId,
        address candidate,
        uint32 rollNumber,
        string calldata name
    ) external payable {
        Session storage s = _sessionAsAuthority(sessionId);
        _register(sessionId, s, candidate, rollNumber, name, msg.value);
        _fund(candidate, msg.value);
    }

    /// @notice Registers several students in one transaction. Atomic: one
    ///         bad row reverts the whole batch. `msg.value` must equal the
    ///         sum of every row's `fundWei`.
    function registerStudents(bytes32 sessionId, StudentInput[] calldata students) external payable {
        Session storage s = _sessionAsAuthority(sessionId);
        uint256 total;
        uint256 n = students.length;
        for (uint256 i = 0; i < n; ++i) {
            StudentInput calldata st = students[i];
            _register(sessionId, s, st.candidate, st.rollNumber, st.name, st.fundWei);
            total += st.fundWei;
        }
        if (total != msg.value) revert FundingMismatch();
        // All state is written before any value leaves the contract.
        for (uint256 i = 0; i < n; ++i) {
            _fund(students[i].candidate, students[i].fundWei);
        }
    }

    function _register(
        bytes32 sessionId,
        Session storage s,
        address candidate,
        uint32 rollNumber,
        string calldata name,
        uint256 fundWei
    ) private {
        if (candidate == address(0)) revert InvalidCandidate();
        Registration storage reg = _registrations[sessionId][rollNumber];
        if (reg.candidate != address(0)) revert RollNumberTaken();
        Submission storage sub = _submissions[sessionId][candidate];
        if (sub.exists) revert CandidateAlreadyRegistered();

        if (s.status != TestStatus.Created && s.status != TestStatus.Unlocked) revert RegistrationClosed();
        if (bytes(name).length > MAX_STUDENT_NAME_LEN) revert NameTooLong();
        if (fundWei > maxStudentFundWei) revert FundingTooLarge();
        // The results tree holds 65,535 leaves and `submissionsCount` is a
        // uint16. The Rust program saturates here, which would leave a
        // 65,536th student unpublishable; refusing them is the same limit
        // applied where it can still be seen.
        if (s.submissionsCount == type(uint16).max) revert TooManyItems();

        uint32[] storage rolls = _rolls[sessionId];
        reg.candidate = candidate;
        reg.rosterIndex = uint32(rolls.length);
        reg.name = name;
        rolls.push(rollNumber);

        uint256 q = s.questionCount;
        sub.exists = true;
        sub.rollNumber = rollNumber;
        // Blank paper: every answer 0xFF, stored inverted as zeros.
        sub.answersInv = new bytes(q);
        sub.timestampsLe = new bytes(2 * q);

        s.submissionsCount += 1;

        emit StudentRegistered(sessionId, rollNumber, false, uint64(block.timestamp));
    }

    function _fund(address candidate, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, ) = candidate.call{value: amount}("");
        if (!ok) revert FundingTransferFailed();
    }

    /// @notice Authority removes a registration before the exam opens,
    ///         freeing the roll number.
    /// @dev Only while Created. After unlock, `submissionsCount` is what
    ///      `publishResults` checks the root against, so it must not move.
    function removeStudent(bytes32 sessionId, uint32 rollNumber) external {
        Session storage s = _sessionAsAuthority(sessionId);
        address candidate = _registrations[sessionId][rollNumber].candidate;
        if (candidate == address(0)) revert NotRegistered();
        if (s.status != TestStatus.Created) revert RegistrationClosed();

        s.submissionsCount -= 1;
        _deleteCandidate(sessionId, rollNumber, candidate);

        emit StudentRemoved(sessionId, rollNumber, uint64(block.timestamp));
    }

    function _deleteCandidate(bytes32 sessionId, uint32 rollNumber, address candidate) private {
        uint32[] storage rolls = _rolls[sessionId];
        uint32 index = _registrations[sessionId][rollNumber].rosterIndex;
        uint32 lastRoll = rolls[rolls.length - 1];
        if (lastRoll != rollNumber) {
            rolls[index] = lastRoll;
            _registrations[sessionId][lastRoll].rosterIndex = index;
        }
        rolls.pop();
        delete _registrations[sessionId][rollNumber];
        delete _submissions[sessionId][candidate];
    }

    /* ------------------------------------------------------------------ */
    /* submit_answers / submit_test / end_test                             */
    /* ------------------------------------------------------------------ */

    /// @notice Candidate writes or clears answers, in any order, while the
    ///         window is open. One byte per answer; 0xFF clears.
    function submitAnswers(bytes32 sessionId, AnswerEntry[] calldata entries) external {
        Session storage s = _session(sessionId);
        Submission storage sub = _submissions[sessionId][msg.sender];
        if (!sub.exists) revert NotRegistered();

        if (s.status != TestStatus.Unlocked) revert SessionNotUnlocked();
        uint256 q = s.questionCount;
        uint256 n = entries.length;
        if (n > q) revert TooManyItems();
        // Validate the whole batch before writing any of it.
        for (uint256 i = 0; i < n; ++i) {
            if (entries[i].questionIndex >= q) revert WrongQuestionIndex();
        }

        uint256 start = s.startTime;
        if (block.timestamp > start + s.durationSeconds) revert ExamWindowClosed();
        // Seconds since startTime, clamped to a u16 as in the Rust program.
        uint256 elapsed = block.timestamp > start ? block.timestamp - start : 0;
        if (elapsed > MAX_DURATION_SECONDS) elapsed = MAX_DURATION_SECONDS;

        if (sub.locked) revert SubmissionLocked();

        bytes1 lo = bytes1(uint8(elapsed));
        bytes1 hi = bytes1(uint8(elapsed >> 8));
        bytes storage answersInv = sub.answersInv;
        bytes storage timestampsLe = sub.timestampsLe;
        for (uint256 i = 0; i < n; ++i) {
            uint256 idx = entries[i].questionIndex;
            answersInv[idx] = ~bytes1(entries[i].answer);
            timestampsLe[2 * idx] = lo;
            timestampsLe[2 * idx + 1] = hi;
        }
    }

    /// @notice Candidate ends their own attempt early.
    function submitTest(bytes32 sessionId) external {
        Session storage s = _session(sessionId);
        Submission storage sub = _submissions[sessionId][msg.sender];
        if (!sub.exists) revert NotRegistered();
        if (s.status != TestStatus.Unlocked) revert SessionNotUnlocked();
        if (sub.locked) revert AlreadyLocked();
        sub.locked = true;
    }

    /// @notice Permissionless: closes the exam window once its time is up.
    function endTest(bytes32 sessionId) external {
        Session storage s = _session(sessionId);
        if (s.status != TestStatus.Unlocked) revert SessionNotUnlocked();
        if (block.timestamp <= uint256(s.startTime) + s.durationSeconds) revert ExamWindowStillOpen();
        s.status = TestStatus.Ended;
    }

    /* ------------------------------------------------------------------ */
    /* reveal_content_key / reveal_answer_key                              */
    /* ------------------------------------------------------------------ */

    /// @notice Authority publishes the question-paper decryption key,
    ///         checked against the commitment made at creation.
    function revealContentKey(bytes32 sessionId, bytes32 contentKey) external {
        Session storage s = _sessionAsAuthority(sessionId);
        if (!s.isUnlocked) revert ContentKeyNotUnlocked();
        if (s.contentKeyRevealed) revert ContentKeyAlreadyRevealed();
        if (sha256(abi.encodePacked(contentKey)) != s.contentKeyCommitment) revert ContentKeyMismatch();

        s.questionsDecryptionKey = contentKey;
        s.contentKeyRevealed = true;

        emit ContentKeyRevealed(sessionId, uint64(block.timestamp));
    }

    /// @notice Authority reveals the flat answer key in chunks, verified
    ///         against the commitment once complete. Requires
    ///         `revealThreshold` approvals, re-checked on every chunk.
    function revealAnswerKey(bytes32 sessionId, uint8 startIndex, bytes calldata chunk, bytes32 salt) external {
        Session storage s = _sessionAsAuthority(sessionId);
        if (s.status != TestStatus.Ended) revert TestNotEnded();
        if (_popcount(s.revealApprovalBitmap) < s.revealThreshold) revert RevealApprovalsNotMet();

        bytes memory key = s.revealedAnswerKey;
        if (startIndex != key.length) revert InvalidChunk();
        uint256 q = s.questionCount;
        if (key.length + chunk.length > q) revert TooManyAnswerKeyEntries();
        // A key byte of 0xFF would score every blank as correct.
        for (uint256 i = 0; i < chunk.length; ++i) {
            if (uint8(chunk[i]) == UNANSWERED) revert ReservedAnswerByte();
        }

        key = bytes.concat(key, chunk);
        s.revealedAnswerKey = key;

        if (key.length == q) {
            bytes32 digest = sha256(
                abi.encodePacked(ANSWER_KEY_V2_DOMAIN, ResultsMerkle.le32(uint32(q)), key, salt)
            );
            if (digest != s.answerKeyCommitment) revert AnswerKeyMismatch();

            s.keyRevealed = true;
            s.salt = salt;
            s.status = TestStatus.Completed;

            emit AnswerKeyRevealed(sessionId, uint8(q), uint64(block.timestamp));
        }
    }

    /* ------------------------------------------------------------------ */
    /* open_results / score_submission / publish_results                   */
    /* ------------------------------------------------------------------ */

    /// @notice Opens the results tree. Must land before any scoring.
    /// @dev Authority only: on Solana this needed the recorded payer's
    ///      signature, and the payer is merged into the authority here.
    function openResults(bytes32 sessionId) external {
        Session storage s = _sessionAsAuthority(sessionId);
        Accumulator storage acc = _accumulators[sessionId];
        if (acc.open) revert ResultsAlreadyOpened();
        if (!s.keyRevealed) revert KeyNotRevealed();
        if (s.resultsPublishedAt != 0) revert ResultsAlreadyPublished();
        acc.open = true;
    }

    /// @notice Permissionless: scores one candidate and appends their
    ///         result to the session's Merkle tree.
    function scoreSubmission(bytes32 sessionId, address candidate) external {
        _score(sessionId, _session(sessionId), candidate);
    }

    /// @notice Permissionless: scores several candidates. Atomic.
    function scoreSubmissions(bytes32 sessionId, address[] calldata candidates) external {
        Session storage s = _session(sessionId);
        for (uint256 i = 0; i < candidates.length; ++i) {
            _score(sessionId, s, candidates[i]);
        }
    }

    function _score(bytes32 sessionId, Session storage s, address candidate) private {
        Submission storage sub = _submissions[sessionId][candidate];
        if (!sub.exists) revert NotRegistered();
        Accumulator storage acc = _accumulators[sessionId];
        if (!acc.open) revert ResultsNotOpened();
        if (!s.keyRevealed) revert KeyNotRevealed();
        if (s.resultsPublishedAt != 0) revert ResultsAlreadyPublished();
        if (sub.scored) revert AlreadyScored();

        bytes memory answers = _answersOf(sub);
        bytes memory timestampsLe = sub.timestampsLe;
        (uint8 score, bool attempted) = _grade(answers, s.revealedAnswerKey, sub.locked);
        uint16 timeTaken = _maxTimestamp(timestampsLe);

        sub.score = score;
        sub.scored = true;

        uint32 rollNumber = sub.rollNumber;
        string memory name = _registrations[sessionId][rollNumber].name;
        uint8 questionCount = s.questionCount;

        bytes32 leaf = ResultsMerkle.leafHash(
            sessionId,
            ResultsMerkle.addressWord(candidate),
            rollNumber,
            bytes(name),
            questionCount,
            score,
            attempted,
            timeTaken,
            ResultsMerkle.answersHash(answers, timestampsLe)
        );

        uint16 index = acc.count;
        // A full tree is reported as TooManyItems, as in the Rust program.
        if (index >= ResultsMerkle.MAX_LEAVES) revert TooManyItems();
        ResultsMerkle.append(acc.frontier, index, leaf);
        acc.count = index + 1;

        emit ResultLeafAppended(
            sessionId,
            index,
            rollNumber,
            candidate,
            name,
            score,
            questionCount,
            attempted,
            timeTaken,
            answers,
            _decodeTimestamps(timestampsLe)
        );
    }

    /// @dev A blank never scores; `attempted` is locked-or-any-answer.
    function _grade(
        bytes memory answers,
        bytes memory key,
        bool locked
    ) private pure returns (uint8 score, bool attempted) {
        attempted = locked;
        uint256 n = answers.length;
        uint256 k = key.length;
        for (uint256 i = 0; i < n; ++i) {
            bytes1 answer = answers[i];
            if (uint8(answer) == UNANSWERED) continue;
            attempted = true;
            if (i < k && key[i] == answer) ++score;
        }
    }

    /// @notice Permissionless: writes the results root onto the session
    ///         once every registered candidate has been scored, and
    ///         deletes the accumulator.
    function publishResults(bytes32 sessionId) external {
        Session storage s = _session(sessionId);
        Accumulator storage acc = _accumulators[sessionId];
        if (!acc.open) revert ResultsNotOpened();
        if (s.status != TestStatus.Completed) revert TestNotEnded();
        if (s.resultsPublishedAt != 0) revert ResultsAlreadyPublished();
        uint16 count = acc.count;
        if (count != s.submissionsCount) revert ResultsIncomplete();

        bytes32 published = ResultsMerkle.publishedRoot(ResultsMerkle.root(acc.frontier, count), count);

        s.resultsRoot = published;
        s.resultsCount = count;
        s.resultsPublishedAt = uint64(block.timestamp);
        delete _accumulators[sessionId];

        emit ResultsPublished(sessionId, published, count, uint64(block.timestamp));
    }

    /* ------------------------------------------------------------------ */
    /* close_candidate / extend_dispute_window                             */
    /* ------------------------------------------------------------------ */

    /// @notice Permissionless: deletes one candidate's registration and
    ///         paper after the dispute window. The `ResultLeafAppended`
    ///         event remains as the record.
    function closeCandidate(bytes32 sessionId, uint32 rollNumber) external {
        _closeCandidate(sessionId, _session(sessionId), rollNumber);
    }

    /// @notice Permissionless: closes several candidates. Atomic.
    function closeCandidates(bytes32 sessionId, uint32[] calldata rollNumbers) external {
        Session storage s = _session(sessionId);
        for (uint256 i = 0; i < rollNumbers.length; ++i) {
            _closeCandidate(sessionId, s, rollNumbers[i]);
        }
    }

    function _closeCandidate(bytes32 sessionId, Session storage s, uint32 rollNumber) private {
        address candidate = _registrations[sessionId][rollNumber].candidate;
        if (candidate == address(0)) revert NotRegistered();
        if (s.resultsPublishedAt == 0) revert ResultsNotPublished();
        if (block.timestamp < uint256(s.resultsPublishedAt) + s.disputeWindowSeconds) revert DisputeWindowOpen();

        // `submissionsCount` is deliberately left alone, as on Solana: it
        // records how many results the published root covers.
        _deleteCandidate(sessionId, rollNumber, candidate);

        emit CandidateClosed(sessionId, rollNumber, uint64(block.timestamp));
    }

    /// @notice Authority lengthens the dispute window. Increase only.
    function extendDisputeWindow(bytes32 sessionId, uint32 newWindowSeconds) external {
        Session storage s = _sessionAsAuthority(sessionId);
        if (newWindowSeconds <= s.disputeWindowSeconds) revert InvalidDisputeWindow();
        if (newWindowSeconds > MAX_DISPUTE_WINDOW_SECONDS) revert InvalidDisputeWindow();
        s.disputeWindowSeconds = newWindowSeconds;
    }

    /* ------------------------------------------------------------------ */
    /* multicall                                                           */
    /* ------------------------------------------------------------------ */

    /// @notice Runs several calls to this contract in one transaction,
    ///         atomically, as the same caller.
    /// @dev The EVM form of a Solana transaction carrying several
    ///      instructions: the dashboard sends "unlock + reveal content
    ///      key" and "end + approve reveal + reveal answer key" as single
    ///      atomic bundles. Not payable, so a bundled call can never see
    ///      a `msg.value`; fund students through `registerStudents`.
    function multicall(bytes[] calldata data) external returns (bytes[] memory results) {
        results = new bytes[](data.length);
        for (uint256 i = 0; i < data.length; ++i) {
            (bool ok, bytes memory ret) = address(this).delegatecall(data[i]);
            if (!ok) {
                // Bubble the inner custom error up unchanged.
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
            results[i] = ret;
        }
    }

    /* ------------------------------------------------------------------ */
    /* Views                                                               */
    /* ------------------------------------------------------------------ */

    /// @notice The id of the session `authority` creates with `testId`.
    /// @dev The analogue of the `["session", authority, test_id]` PDA. The
    ///      chain id and this contract's address are mixed in for the same
    ///      reason a PDA depends on its program id: an id, and so a result
    ///      leaf, can never be valid against another deployment.
    function sessionIdOf(address authority, uint64 testId) public view returns (bytes32) {
        return sha256(abi.encodePacked("DECEXAM_SESSION_V1", block.chainid, address(this), authority, testId));
    }

    function getSession(bytes32 sessionId) public view returns (SessionView memory v) {
        Session storage s = _sessions[sessionId];
        v.sessionId = sessionId;
        v.closed = _retired[sessionId];
        if (s.authority == address(0)) return v;

        v.exists = true;
        v.testId = s.testId;
        v.authority = s.authority;
        v.name = s.name;
        v.signers = s.signers;
        v.threshold = s.threshold;
        v.approvalBitmap = s.approvalBitmap;
        v.revealThreshold = s.revealThreshold;
        v.revealApprovalBitmap = s.revealApprovalBitmap;
        v.startTime = s.startTime;
        v.isUnlocked = s.isUnlocked;
        v.questionCount = s.questionCount;
        v.durationSeconds = s.durationSeconds;
        v.questionsContentHash = s.questionsContentHash;
        v.questionsUri = s.questionsUri;
        v.contentKeyCommitment = s.contentKeyCommitment;
        v.questionsDecryptionKey = s.questionsDecryptionKey;
        v.contentKeyRevealed = s.contentKeyRevealed;
        v.answerKeyCommitment = s.answerKeyCommitment;
        v.revealedAnswerKey = s.revealedAnswerKey;
        v.keyRevealed = s.keyRevealed;
        v.salt = s.salt;
        v.status = s.status;
        v.disputeWindowSeconds = s.disputeWindowSeconds;
        v.submissionsCount = s.submissionsCount;
        v.resultsCount = s.resultsCount;
        v.resultsRoot = s.resultsRoot;
        v.resultsPublishedAt = s.resultsPublishedAt;
    }

    /// @notice Every session id ever created, including closed ones.
    function sessionCount() external view returns (uint256) {
        return _sessionIds.length;
    }

    function getSessionIds(uint256 offset, uint256 limit) external view returns (bytes32[] memory) {
        return _slice(_sessionIds, offset, limit);
    }

    /// @notice A page of full sessions, in creation order. Closed sessions
    ///         come back with `exists == false, closed == true`.
    function getSessions(uint256 offset, uint256 limit) external view returns (SessionView[] memory out) {
        bytes32[] memory ids = _slice(_sessionIds, offset, limit);
        out = new SessionView[](ids.length);
        for (uint256 i = 0; i < ids.length; ++i) {
            out[i] = getSession(ids[i]);
        }
    }

    function sessionCountByAuthority(address authority) external view returns (uint256) {
        return _sessionIdsByAuthority[authority].length;
    }

    function getSessionIdsByAuthority(
        address authority,
        uint256 offset,
        uint256 limit
    ) external view returns (bytes32[] memory) {
        return _slice(_sessionIdsByAuthority[authority], offset, limit);
    }

    /// @notice Students currently registered (drops as candidates are
    ///         removed or closed, unlike `submissionsCount`).
    function rosterCount(bytes32 sessionId) external view returns (uint256) {
        return _rolls[sessionId].length;
    }

    /// @notice A page of the roster. Order is registration order until a
    ///         student is removed, which moves the last row into the gap.
    function getRoster(
        bytes32 sessionId,
        uint256 offset,
        uint256 limit
    ) external view returns (RosterEntry[] memory out) {
        uint32[] storage rolls = _rolls[sessionId];
        uint256 total = rolls.length;
        if (offset >= total) return out;
        // Compared this way round so a huge `limit` cannot overflow.
        uint256 end = limit > total - offset ? total : offset + limit;
        out = new RosterEntry[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            uint32 roll = rolls[i];
            Registration storage reg = _registrations[sessionId][roll];
            Submission storage sub = _submissions[sessionId][reg.candidate];
            RosterEntry memory e = out[i - offset];
            e.rollNumber = roll;
            e.candidate = reg.candidate;
            e.name = reg.name;
            e.locked = sub.locked;
            e.score = sub.score;
            e.scored = sub.scored;
            e.attempted = sub.locked || _hasAnswer(sub);
        }
    }

    function getCandidateByRoll(bytes32 sessionId, uint32 rollNumber) external view returns (CandidateView memory) {
        return _candidateView(sessionId, rollNumber, _registrations[sessionId][rollNumber].candidate);
    }

    function getCandidate(bytes32 sessionId, address candidate) external view returns (CandidateView memory) {
        return _candidateView(sessionId, _submissions[sessionId][candidate].rollNumber, candidate);
    }

    function _candidateView(
        bytes32 sessionId,
        uint32 rollNumber,
        address candidate
    ) private view returns (CandidateView memory v) {
        Submission storage sub = _submissions[sessionId][candidate];
        if (!sub.exists) return v;
        v.exists = true;
        v.rollNumber = rollNumber;
        v.candidate = candidate;
        v.name = _registrations[sessionId][rollNumber].name;
        v.answers = _answersOf(sub);
        v.timestamps = _decodeTimestamps(sub.timestampsLe);
        v.locked = sub.locked;
        v.score = sub.score;
        v.scored = sub.scored;
        v.attempted = sub.locked || _hasAnswer(sub);
    }

    /// @notice Scans sessions `[offset, offset + limit)` in creation order
    ///         for a registration at `rollNumber`, returning the matching
    ///         session ids and the names registered there.
    /// @dev Backs the "log in with name + roll number" lookup, which on
    ///      Solana scanned every registration account. Closed sessions
    ///      are skipped.
    function findRegistrations(
        uint32 rollNumber,
        uint256 offset,
        uint256 limit
    ) external view returns (bytes32[] memory sessionIds, string[] memory names) {
        bytes32[] memory ids = _slice(_sessionIds, offset, limit);
        bytes32[] memory hitIds = new bytes32[](ids.length);
        uint256 hits;
        for (uint256 i = 0; i < ids.length; ++i) {
            if (
                _sessions[ids[i]].authority != address(0) &&
                _registrations[ids[i]][rollNumber].candidate != address(0)
            ) {
                hitIds[hits++] = ids[i];
            }
        }
        sessionIds = new bytes32[](hits);
        names = new string[](hits);
        for (uint256 i = 0; i < hits; ++i) {
            sessionIds[i] = hitIds[i];
            names[i] = _registrations[hitIds[i]][rollNumber].name;
        }
    }

    function getAccumulator(bytes32 sessionId) external view returns (AccumulatorView memory v) {
        Accumulator storage acc = _accumulators[sessionId];
        v.open = acc.open;
        v.count = acc.count;
        v.frontier = acc.frontier;
    }

    /// @notice Verifies a result certificate on-chain: `leaf` is the leaf
    ///         hash, `index` its position, `proof` its 16 siblings
    ///         bottom-up. False until results are published.
    function verifyResult(
        bytes32 sessionId,
        bytes32 leaf,
        uint256 index,
        bytes32[] calldata proof
    ) external view returns (bool) {
        Session storage s = _sessions[sessionId];
        if (s.resultsPublishedAt == 0) return false;
        return ResultsMerkle.verify(leaf, index, proof, s.resultsCount, s.resultsRoot);
    }

    /* ------------------------------------------------------------------ */
    /* Internals                                                           */
    /* ------------------------------------------------------------------ */

    /// @dev The caller's bit in the approval bitmaps: first match in
    ///      `signers`, as `.position()` in the Rust program.
    function _signerBit(Session storage s) private view returns (uint8) {
        address[] storage signers = s.signers;
        uint256 n = signers.length;
        for (uint256 i = 0; i < n; ++i) {
            if (signers[i] == msg.sender) return uint8(1 << i);
        }
        revert UnauthorizedSigner();
    }

    function _popcount(uint8 x) private pure returns (uint8 n) {
        while (x != 0) {
            x &= x - 1;
            ++n;
        }
    }

    /// @dev The paper as the rest of the system knows it: 0xFF = blank.
    function _answersOf(Submission storage sub) private view returns (bytes memory answers) {
        answers = sub.answersInv;
        for (uint256 i = 0; i < answers.length; ++i) {
            answers[i] = ~answers[i];
        }
    }

    function _hasAnswer(Submission storage sub) private view returns (bool) {
        bytes memory inv = sub.answersInv;
        for (uint256 i = 0; i < inv.length; ++i) {
            if (inv[i] != 0) return true;
        }
        return false;
    }

    function _decodeTimestamps(bytes memory le) private pure returns (uint16[] memory out) {
        uint256 n = le.length / 2;
        out = new uint16[](n);
        for (uint256 i = 0; i < n; ++i) {
            out[i] = uint16(uint8(le[2 * i])) | (uint16(uint8(le[2 * i + 1])) << 8);
        }
    }

    function _maxTimestamp(bytes memory le) private pure returns (uint16 max) {
        uint256 n = le.length / 2;
        for (uint256 i = 0; i < n; ++i) {
            uint16 t = uint16(uint8(le[2 * i])) | (uint16(uint8(le[2 * i + 1])) << 8);
            if (t > max) max = t;
        }
    }

    function _slice(
        bytes32[] storage source,
        uint256 offset,
        uint256 limit
    ) private view returns (bytes32[] memory out) {
        uint256 total = source.length;
        if (offset >= total) return out;
        // Compared this way round so a huge `limit` cannot overflow.
        uint256 end = limit > total - offset ? total : offset + limit;
        out = new bytes32[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            out[i - offset] = source[i];
        }
    }
}
