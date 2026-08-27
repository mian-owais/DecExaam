import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import Icon from "../components/Icon";
import { loadRecentSession } from "../recentSession";
import { useRole } from "../role";

function parseRoll(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function CreatorHome() {
  const navigate = useNavigate();
  const recent = loadRecentSession();
  const [pdaInput, setPdaInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const openExistingSession = () => {
    try {
      const pda = new PublicKey(pdaInput.trim());
      setError(null);
      navigate(`/session/${pda.toBase58()}`);
    } catch {
      setError("that doesn't look like a valid test pubkey");
    }
  };

  return (
    <section className="card">
      <h2>
        <Icon name="plus" size={18} /> Test Creator
      </h2>
      <p className="hint">Author tests, manage the roster, and run the exam lifecycle. Needs a wallet.</p>

      <button type="button" onClick={() => navigate("/create")} style={{ marginBottom: 14 }}>
        + Create a new test
      </button>

      <h3 style={{ fontSize: "0.85rem", marginBottom: 6 }}>Open an existing test</h3>
      <p className="hint">Paste a test pubkey to watch or act on it (e.g. as a signer or the authority).</p>
      <div className="row wrap">
        <input
          value={pdaInput}
          onChange={(e) => setPdaInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && openExistingSession()}
          placeholder="test pubkey"
        />
        <button onClick={openExistingSession}>Open</button>
      </div>
      {error && <p className="hint error">{error}</p>}
      {recent && (
        <p className="hint">
          Last test: <Link className="mono" to={`/session/${recent}`}>{recent}</Link>
        </p>
      )}
    </section>
  );
}

function TakerHome() {
  const navigate = useNavigate();
  const [pdaInput, setPdaInput] = useState("");
  const [rollInput, setRollInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const continueTest = () => {
    let pda: PublicKey;
    try {
      pda = new PublicKey(pdaInput.trim());
    } catch {
      setError("that doesn't look like a valid test pubkey");
      return;
    }
    const roll = parseRoll(rollInput);
    if (roll === null) {
      setError("enter a valid roll number");
      return;
    }
    setError(null);
    navigate(`/session/${pda.toBase58()}/take?roll=${roll}`);
  };

  return (
    <section className="card">
      <h2>
        <Icon name="edit" size={18} /> Test Taker
      </h2>
      <p className="hint">Register for a test and answer questions. No wallet, no password -- just your name.</p>

      <button type="button" onClick={() => navigate("/join")} style={{ marginBottom: 14 }}>
        + Join a test
      </button>

      <h3 style={{ fontSize: "0.85rem", marginBottom: 6 }}>Continue a test you've already joined</h3>
      <p className="hint">Enter the test and the roll number you were given when you registered.</p>
      <div className="row wrap">
        <input value={pdaInput} onChange={(e) => setPdaInput(e.target.value)} placeholder="test pubkey" />
        <input
          value={rollInput}
          onChange={(e) => setRollInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && continueTest()}
          placeholder="roll number"
          type="number"
          min={1}
          style={{ maxWidth: 130 }}
        />
        <button onClick={continueTest}>Continue</button>
      </div>
      {error && <p className="hint error">{error}</p>}
      <p className="hint" style={{ marginTop: 12 }}>
        Want to request to join a test yourself instead of waiting to be registered?{" "}
        <Link to="/student/dashboard">Use your student account</Link>.
      </p>
    </section>
  );
}

export default function Home() {
  const { role } = useRole();
  if (role === null) return <Navigate to="/login" replace />;
  return role === "creator" ? <CreatorHome /> : <TakerHome />;
}
