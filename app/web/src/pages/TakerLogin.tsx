import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";

function parseRoll(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export default function TakerLogin() {
  const navigate = useNavigate();
  const [pdaInput, setPdaInput] = useState("");
  const [rollInput, setRollInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const continueTest = () => {
    let pda: PublicKey;
    try {
      pda = new PublicKey(pdaInput.trim());
    } catch {
      setError("that doesn't look like a valid session pubkey");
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
      <h2>Welcome back</h2>
      <p className="hint">
        Your roll number is your only credential -- enter the session you registered for and the roll number you
        were given.
      </p>
      <div className="row wrap" style={{ marginTop: 8 }}>
        <input value={pdaInput} onChange={(e) => setPdaInput(e.target.value)} placeholder="session pubkey" />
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
        Haven't registered yet? <Link to="/join">Browse open tests instead</Link>.
      </p>
    </section>
  );
}
