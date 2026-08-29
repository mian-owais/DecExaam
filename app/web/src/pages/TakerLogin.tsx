import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { findStudentSessions, type StudentSessionMatch } from "../rollNumber";
import { describeError, readOnlyProgram } from "../solana";
import AuthShell from "../components/AuthShell";

type MatchWithName = StudentSessionMatch & { sessionName: string };

export default function TakerLogin() {
  const navigate = useNavigate();
  const [nameInput, setNameInput] = useState("");
  const [cnicInput, setCnicInput] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<MatchWithName[] | null>(null);

  const goToTest = (m: StudentSessionMatch) =>
    navigate(`/session/${m.sessionPda.toBase58()}/take?roll=${m.rollNumber}`);

  const continueLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = nameInput.trim();
    const cnic = cnicInput.trim();
    if (!name || !cnic) {
      setError("enter your name and CNIC");
      return;
    }
    setChecking(true);
    setError(null);
    setChoices(null);
    try {
      const matches = await findStudentSessions(name, cnic);
      if (matches.length === 0) {
        setError("No registration found for that name and CNIC. Ask your teacher to register you.");
        return;
      }
      if (matches.length === 1) {
        goToTest(matches[0]);
        return;
      }
      // Registered under this name+CNIC in more than one session -- fetch
      // each one's display name so they can be told apart, rather than
      // guessing which test to open.
      const withNames = await Promise.all(
        matches.map(async (m) => {
          const acc = await readOnlyProgram.account.testSession.fetch(m.sessionPda).catch(() => null);
          return { ...m, sessionName: (acc as { name?: string } | null)?.name || m.sessionPda.toBase58() };
        })
      );
      setChoices(withNames);
    } catch (err) {
      setError(`couldn't check your registration -- ${describeError(err)}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <AuthShell
      eyebrow="Test Taker"
      tagline="No wallet, no student account -- just the name and ID your teacher registered you with."
      stats={[
        { value: "No wallet", label: "needed to take a test you're registered for" },
        { value: "Instant", label: "matched straight to your test, no pubkey to remember" },
        { value: "Verifiable", label: "your submission is recorded on-chain" },
      ]}
    >
      <h2>Welcome back</h2>
      <p className="hint">
        Enter the same name and CNIC your teacher registered you with -- you'll go straight to your test, no
        test pubkey or roll number to remember.
      </p>
      {/* Labels are sr-only rather than absent: the two fields read
          unambiguously in context, so a visible label each would just add
          noise, but the placeholders they used to rely on disappear as
          soon as the student types and are not announced as field names. */}
      <form onSubmit={continueLogin} noValidate>
        <div className="row wrap" style={{ marginTop: 8 }}>
          <label className="sr-only" htmlFor="taker-name">
            Full name
          </label>
          <input
            id="taker-name"
            autoComplete="name"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder="full name"
          />
          <label className="sr-only" htmlFor="taker-cnic">
            CNIC
          </label>
          <input
            id="taker-cnic"
            value={cnicInput}
            onChange={(e) => setCnicInput(e.target.value)}
            placeholder="CNIC (e.g. 42101-1234567-1)"
          />
          <button type="submit" disabled={checking} className="auth-inline-submit">
            {checking && <span className="btn-spinner" aria-hidden="true" />}
            {checking ? "Checking..." : "Continue"}
          </button>
        </div>
      </form>
      {checking && (
        <p className="hint" aria-live="polite">
          checking your registration...
        </p>
      )}
      {error && (
        <p className="hint error" role="alert">
          {error}
        </p>
      )}
      {choices && (
        <div style={{ marginTop: 12 }}>
          <p className="hint">You're registered under this name and CNIC for more than one test -- pick one:</p>
          <div className="row wrap">
            {choices.map((c) => (
              <button key={c.sessionPda.toBase58()} type="button" onClick={() => goToTest(c)}>
                {c.sessionName}
              </button>
            ))}
          </div>
        </div>
      )}
      <p className="hint" style={{ marginTop: 12 }}>
        Don't know if you're registered? <Link to="/join">Browse open tests instead</Link>.
      </p>
      <p className="hint" style={{ marginTop: 4 }}>
        Don't have a registration yet? <Link to="/student/register">Create a student account</Link> to request to
        join a test yourself.
      </p>
    </AuthShell>
  );
}
