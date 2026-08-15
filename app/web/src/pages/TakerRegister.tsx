import { useNavigate } from "react-router-dom";

/**
 * "Registering" for a student is a real one-time on-chain action --
 * self_register_student, picking a specific session -- unlike a creator's
 * wallet-is-the-account non-event. The actual browse+register UI already
 * lives at /join; this page is just the first-time-focused entry into it.
 */
export default function TakerRegister() {
  const navigate = useNavigate();

  return (
    <section className="card">
      <h2>Welcome to DecExam</h2>
      <p className="hint">
        No wallet, no password -- just your name and CNIC. Pick the test your teacher told you about, register, and
        you'll get a roll number to use every time you come back.
      </p>
      <button type="button" onClick={() => navigate("/join")} style={{ marginTop: 8 }}>
        Browse open tests to register
      </button>
    </section>
  );
}
