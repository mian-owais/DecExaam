import { useNavigate } from "react-router-dom";

/**
 * Students never register themselves -- the teacher registers every
 * candidate (see RegisterStudents.tsx) with a name and CNIC. The
 * browse+take-test UI lives at /join; this page is just the
 * first-time-focused entry into it.
 */
export default function TakerRegister() {
  const navigate = useNavigate();

  return (
    <section className="card">
      <h2>Welcome to DecExam</h2>
      <p className="hint">
        No wallet, no password -- just the name and CNIC your teacher registered you with. Pick the test your
        teacher told you about and enter them to begin.
      </p>
      <button type="button" onClick={() => navigate("/join")} style={{ marginTop: 8 }}>
        Browse open tests
      </button>
    </section>
  );
}
