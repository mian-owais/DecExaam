import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { loginStudent } from "../studentApi";
import { useStudentAuth } from "../studentAuth";

export default function StudentLogin() {
  const navigate = useNavigate();
  const { refresh } = useStudentAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (!email.trim() || !password) {
      setError("enter your email and password");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await loginStudent(email.trim(), password);
      await refresh();
      navigate("/student/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "login failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card" style={{ maxWidth: 420 }}>
      <h2>Student account login</h2>
      <p className="hint">
        Not the same as taking a specific test with a roll number -- this is your DecExam student account, used to
        browse and request open tests.
      </p>
      <div className="reg-form-grid" style={{ gridTemplateColumns: "1fr" }}>
        <div className="reg-field">
          <label>Email address</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleSubmit()} />
        </div>
        <div className="reg-field">
          <label>Password</label>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleSubmit()} />
        </div>
      </div>
      {error && <p className="hint error">{error}</p>}
      <div className="row wrap" style={{ marginTop: 8 }}>
        <button onClick={handleSubmit} disabled={submitting}>
          {submitting ? "Logging in..." : "Log in"}
        </button>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        Don't have a student account yet? <Link to="/student/register">Create one</Link>.
      </p>
      <p className="hint" style={{ marginTop: 4 }}>
        Already registered for a specific test by your teacher? <Link to="/login/taker">Log in with your roll number</Link>.
      </p>
    </section>
  );
}
