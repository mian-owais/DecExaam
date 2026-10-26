import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { findStudentSessions, type StudentSessionMatch } from "../rollNumber";
import { connection, describeError } from "../solana";
import { decodeSession } from "../accountDecode";
import AuthShell from "../components/AuthShell";

type MatchWithName = StudentSessionMatch & { sessionName: string };

export default function TakerLogin() {
  const navigate = useNavigate();
  const [nameInput, setNameInput] = useState("");
  const [rollInput, setRollInput] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<MatchWithName[] | null>(null);

  const goToTest = (m: StudentSessionMatch) =>
    navigate(`/session/${m.sessionPda.toBase58()}/take?roll=${m.rollNumber}`);

  const continueLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = nameInput.trim();
    const typedRoll = rollInput.trim();
    if (!name || !typedRoll) {
      setError("enter your name and roll number");
      return;
    }
    setChecking(true);
    setError(null);
    setChoices(null);
    try {
      const outcome = await findStudentSessions(name, typedRoll);
      if (!outcome.ok) {
        setError(
          outcome.reason === "no-such-name"
            ? `No one is registered as "${name}" for any test. Check the spelling of your name, or ask your ` +
              `teacher to register you.`
            : `"${name}" is registered, but not under roll number "${typedRoll}". ` +
              (outcome.registeredRolls.length > 0
                ? `Registered under ${outcome.registeredRolls.length === 1 ? "roll number" : "roll numbers"} ` +
                  `${outcome.registeredRolls.join(", ")} -- try one of those, or the label your teacher gave you.`
                : `Check the roll number your teacher gave you.`)
        );
        return;
      }
      const matches = outcome.matches;
      if (matches.length === 1) {
        goToTest(matches[0]);
        return;
      }
      // Registered under this name+roll in more than one session -- fetch
      // each one's display name so they can be told apart, rather than
      // guessing which test to open.
      const withNames = await Promise.all(
        matches.map(async (m) => {
          // Layout-aware: the strict v1 fetch threw for a v2 session, so every
          // v2 exam in this list was named "Untitled test".
          const acc = await connection
            .getAccountInfo(m.sessionPda)
            .then((info) => (info ? decodeSession(info.data) : null))
            .catch(() => null);
          const pda = m.sessionPda.toBase58();
          // Falling back to the raw 44-character pubkey made a button no
          // phone could fit, which pushed the entire card wider than the
          // viewport and cut off every other line on the page.
          const named = (acc as { name?: string } | null)?.name?.trim();
          return { ...m, sessionName: named || `Untitled test ${pda.slice(0, 4)}...${pda.slice(-4)}` };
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
        Enter the same name your teacher registered you with, and your roll number -- you'll go straight to your test, no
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
          <label className="sr-only" htmlFor="taker-roll">
            Roll number
          </label>
          <input
            id="taker-roll"
            value={rollInput}
            onChange={(e) => setRollInput(e.target.value)}
            placeholder="roll number (e.g. 12)"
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
          <p className="hint">You're registered under this name and roll number for more than one test -- pick one:</p>
          <div className="test-picker">
            {choices.map((c) => (
              <button key={c.sessionPda.toBase58()} type="button" onClick={() => goToTest(c)}>
                <span className="test-picker-name">{c.sessionName}</span>
                <span className="test-picker-roll">Roll number {c.rollNumber}</span>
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
