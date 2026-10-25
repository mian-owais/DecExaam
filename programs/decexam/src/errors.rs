use anchor_lang::prelude::*;

#[error_code]
pub enum DecExamError {
    #[msg("Question count must be greater than zero")]
    InvalidQuestionCount,
    #[msg("Too many signers or questions provided (exceeds program maximum)")]
    TooManyItems,
    #[msg("Threshold must be between 1 and the number of signers")]
    InvalidThreshold,
    #[msg("Signer is not authorized for this test session")]
    UnauthorizedSigner,
    #[msg("Signer has already approved this unlock")]
    AlreadyApproved,
    #[msg("Session is already unlocked")]
    AlreadyUnlocked,
    #[msg("Unlock conditions not yet met: need both signer threshold and start time")]
    UnlockConditionsNotMet,
    #[msg("Session must be unlocked before answers can be submitted")]
    SessionNotUnlocked,
    #[msg("The exam window has closed")]
    ExamWindowClosed,
    #[msg("The exam window has not closed yet")]
    ExamWindowStillOpen,
    #[msg("Submitted question index is out of range for this test")]
    WrongQuestionIndex,
    #[msg("Answer exceeds the maximum allowed length")]
    AnswerTooLong,
    #[msg("This submission is already locked; no further answers can be submitted")]
    SubmissionLocked,
    #[msg("This submission has already been locked")]
    AlreadyLocked,
    #[msg("The test has not ended yet")]
    TestNotEnded,
    #[msg("Provided answer key does not match the committed hash")]
    AnswerKeyMismatch,
    #[msg("Answer key chunk starts at the wrong index")]
    InvalidChunk,
    #[msg("Answer key chunk would exceed the question count")]
    TooManyAnswerKeyEntries,
    #[msg("The answer key has not been fully revealed yet")]
    KeyNotRevealed,
    #[msg("This submission has already been scored")]
    AlreadyScored,
    #[msg("Student registration is closed once the test has ended")]
    RegistrationClosed,
    #[msg("Student name exceeds the maximum allowed length")]
    NameTooLong,
    #[msg("Session name exceeds the maximum allowed length")]
    SessionNameTooLong,
    #[msg("Submission must be scored before a certificate can be issued")]
    NotScored,
    #[msg("Session must be unlocked before the content key can be revealed")]
    ContentKeyNotUnlocked,
    #[msg("Content key has already been revealed")]
    ContentKeyAlreadyRevealed,
    #[msg("Provided content key does not match the committed hash")]
    ContentKeyMismatch,
    #[msg("Not enough signer approvals yet to reveal the answer key")]
    RevealApprovalsNotMet,
    #[msg("Answer byte cap must be between 1 and the program maximum")]
    InvalidAnswerByteCap,

    #[msg("Exam duration must be positive and fit a u16 of seconds")]
    InvalidDuration,

    #[msg("Dispute window is outside the allowed range")]
    InvalidDisputeWindow,

    #[msg("Student funding exceeds the per-student cap")]
    FundingTooLarge,

    #[msg("0xFF is reserved to mean 'unanswered' and cannot be an answer key byte")]
    ReservedAnswerByte,

    #[msg("Session still has registered candidates")]
    SessionHasCandidates,

    #[msg("Results have already been published for this session")]
    ResultsAlreadyPublished,

    #[msg("Results have not been published yet")]
    ResultsNotPublished,

    #[msg("Not every registered candidate has been scored")]
    ResultsIncomplete,

    #[msg("The dispute window has not closed yet")]
    DisputeWindowOpen,

    /// Approvals are recorded as a bitmap indexed by position in
    /// `signers`, and resolution takes the *first* match, so a repeated
    /// pubkey can only ever set one bit. A duplicate therefore makes the
    /// threshold unreachable and permanently bricks the session rather
    /// than weakening it -- refused at init, where it is still fixable.
    #[msg("The signer set contains a duplicate pubkey")]
    DuplicateSigner,
}
