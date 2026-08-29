import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { loginStudent } from "../studentApi";
import { useStudentAuth } from "../studentAuth";
import AuthShell from "../components/AuthShell";
import Icon from "../components/Icon";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Phase = "idle" | "submitting" | "success";

export default function StudentLogin() {
  const navigate = useNavigate();
  const { refresh } = useStudentAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [phase, setPhase] = useState<Phase>("idle");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);

  const validate = (): boolean => {
    const next: typeof fieldErrors = {};
    if (!email.trim()) next.email = "Enter your email address.";
    else if (!EMAIL_RE.test(email.trim())) next.email = "Enter a valid email address.";
    if (!password) next.password = "Enter your password.";
    setFieldErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (phase === "submitting" || phase === "success") return; // no double submissions
    setFormError(null);
    if (!validate()) return;
    setPhase("submitting");
    try {
      await loginStudent(email.trim(), password, remember);
      await refresh();
      setPhase("success");
      // Brief confirmation beat before navigating away, not an artificial
      // delay -- refresh() above has already resolved by the time this
      // fires, so nothing is blocked waiting on it.
      setTimeout(() => navigate("/student/dashboard"), 500);
    } catch (err) {
      setPhase("idle");
      setFormError(err instanceof Error ? err.message : "Incorrect email or password. Please try again.");
    }
  };

  const disabled = phase === "submitting" || phase === "success";

  return (
    <AuthShell
      eyebrow="Student Account"
      tagline="Browse open tests, request to join, and track your approvals -- all from one account."
      stats={[
        { value: "Self-serve", label: "browse and request open tests anytime" },
        { value: "One account", label: "reused across every test you join" },
        { value: "Encrypted", label: "ID details stored encrypted, never shown in full" },
      ]}
    >
      <h2>Welcome back</h2>
      <p className="hint">Sign in to access your secure examination workspace.</p>

      {/* A real <form> around the credentials: browsers key their
          save-password prompt off an actual form submission, so without
          this the autoComplete hints below describe fields the password
          manager is never told were submitted. It also makes Enter work
          from any field, which the per-input onKeyDown handlers used to
          approximate one input at a time. */}
      <form onSubmit={handleSubmit} noValidate>
      <div className="reg-form-grid" style={{ gridTemplateColumns: "1fr" }}>
        <div className="reg-field">
          <label htmlFor="student-email">Email address</label>
          <input
            id="student-email"
            type="email"
            autoComplete="email"
            value={email}
            disabled={disabled}
            aria-invalid={!!fieldErrors.email}
            aria-describedby={fieldErrors.email ? "student-email-error" : undefined}
            onChange={(e) => {
              setEmail(e.target.value);
              if (fieldErrors.email) setFieldErrors((f) => ({ ...f, email: undefined }));
            }}
          />
          {fieldErrors.email && (
            <p className="hint error" id="student-email-error" role="alert">
              {fieldErrors.email}
            </p>
          )}
        </div>
        <div className="reg-field">
          <label htmlFor="student-password">Password</label>
          <div className="password-field">
            <input
              id="student-password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              disabled={disabled}
              aria-invalid={!!fieldErrors.password}
              aria-describedby={fieldErrors.password ? "student-password-error" : undefined}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: undefined }));
              }}
              />
            <button
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              tabIndex={-1}
            >
              <Icon name={showPassword ? "eyeOff" : "eye"} size={16} />
            </button>
          </div>
          {fieldErrors.password && (
            <p className="hint error" id="student-password-error" role="alert">
              {fieldErrors.password}
            </p>
          )}
        </div>
      </div>

      <label className="remember-device-field">
        <input type="checkbox" checked={remember} disabled={disabled} onChange={(e) => setRemember(e.target.checked)} />
        Remember this device
      </label>

      {formError && (
        <p className="hint error" role="alert" style={{ marginTop: 10 }}>
          {formError}
        </p>
      )}

      <div className="row wrap" style={{ marginTop: 12 }}>
        <button
          type="submit"
          disabled={disabled}
          className={`auth-submit-btn${phase === "success" ? " auth-submit-success" : ""}`}
        >
          {phase === "submitting" && (
            <>
              <span className="btn-spinner" aria-hidden="true" /> Signing in...
            </>
          )}
          {phase === "success" && (
            <>
              <Icon name="check" size={16} /> Authenticated
            </>
          )}
          {phase === "idle" && (
            <>
              Sign in <Icon name="arrowRight" size={15} />
            </>
          )}
        </button>
      </div>
      </form>

      <p className="hint" style={{ marginTop: 12 }}>
        Don't have a student account yet? <Link to="/student/register">Create one</Link>.
      </p>
      <p className="hint" style={{ marginTop: 4 }}>
        Already registered for a specific test by your teacher? <Link to="/login/taker">Log in with your roll number</Link>.
      </p>
    </AuthShell>
  );
}
