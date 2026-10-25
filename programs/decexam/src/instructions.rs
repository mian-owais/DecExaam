pub mod initialize_test_session;
pub mod approve_unlock;
pub mod unlock_session;
pub mod close_session;
pub mod register_student;
pub mod remove_student;
pub mod end_test;
pub mod submit_answers;
pub mod submit_test;
pub mod reveal_content_key;
pub mod reveal_answer_key;
pub mod approve_reveal;
pub mod score_submission;
pub mod issue_certificate;

pub use initialize_test_session::*;
pub use approve_unlock::*;
pub use unlock_session::*;
pub use close_session::*;
pub use register_student::*;
pub use remove_student::*;
pub use end_test::*;
pub use submit_answers::*;
pub use submit_test::*;
pub use reveal_content_key::*;
pub use reveal_answer_key::*;
pub use approve_reveal::*;
pub use score_submission::*;
pub use issue_certificate::*;

// v2. Separate modules beside the v1 ones rather than replacing them:
// v1 sessions are live on devnet and keep working against the same
// upgraded binary, so every v1 handler has to stay exactly as it is.
pub mod initialize_test_session_v2;
pub mod approve_reveal_v2;
pub mod approve_unlock_v2;
pub mod unlock_session_v2;
pub mod close_session_v2;
pub mod register_student_v2;
pub mod remove_student_v2;
pub mod end_test_v2;
pub mod submit_answers_v2;
pub mod submit_test_v2;
pub mod reveal_content_key_v2;
pub mod reveal_answer_key_v2;
pub mod score_submission_v2;

pub use initialize_test_session_v2::*;
pub use approve_reveal_v2::*;
pub use approve_unlock_v2::*;
pub use unlock_session_v2::*;
pub use close_session_v2::*;
pub use register_student_v2::*;
pub use remove_student_v2::*;
pub use end_test_v2::*;
pub use submit_answers_v2::*;
pub use submit_test_v2::*;
pub use reveal_content_key_v2::*;
pub use reveal_answer_key_v2::*;
pub use score_submission_v2::*;

// v2 results and reclaim.
pub mod open_results;
pub mod publish_results;
pub mod close_candidate;
pub mod extend_dispute_window;

pub use open_results::*;
pub use publish_results::*;
pub use close_candidate::*;
pub use extend_dispute_window::*;

