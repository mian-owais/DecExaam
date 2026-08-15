import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import Badge from "../components/Badge";
import Icon from "../components/Icon";
import { TileButton } from "../components/Tile";
import { loadRecentSession } from "../recentSession";

const FLOW: { icon: Parameters<typeof Icon>[0]["name"]; label: string }[] = [
  { icon: "plus", label: "Create" },
  { icon: "users", label: "Register" },
  { icon: "edit", label: "Take test" },
  { icon: "bar", label: "Score" },
  { icon: "check", label: "Verify" },
  { icon: "award", label: "Certify" },
];

export default function Home() {
  const navigate = useNavigate();
  const [pdaInput, setPdaInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recent = loadRecentSession();

  const openSession = () => {
    try {
      const pda = new PublicKey(pdaInput.trim());
      setError(null);
      navigate(`/session/${pda.toBase58()}`);
    } catch {
      setError("that doesn't look like a valid session pubkey");
    }
  };

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="hero-eyebrow">Decentralized Examination</p>
          <h2>Exams, run on-chain.</h2>
          <p>
            Author multi-type tests with a hash-committed answer key, run them with zero wallet friction for
            students, and score immediately and deterministically once the key is revealed.
          </p>
          <div className="hero-badges">
            <Badge tone="accent">No wallet for students</Badge>
            <Badge tone="success">Commit-reveal answer key</Badge>
            <Badge tone="neutral">On-chain certificates</Badge>
          </div>
        </div>
        <div className="hero-flow">
          {FLOW.map((step) => (
            <div className="hero-flow-item" key={step.label}>
              <Icon name={step.icon} size={18} />
              <span>{step.label}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="home-top-row">
        <TileButton
          icon="plus"
          title="Create a new session"
          description="Set signers, threshold, questions, and the answer-key commitment."
          onClick={() => navigate("/create")}
        />
        <TileButton
          icon="users"
          title="I'm a student -- join a test"
          description="Pick an open session and register yourself. No wallet needed."
          onClick={() => navigate("/join")}
        />

        <section className="card">
          <h2>Open an existing session</h2>
          <p className="hint">
            Paste a session pubkey to watch or act on it (e.g. as a signer or candidate on someone else's session).
          </p>
          <div className="row wrap">
            <input
              value={pdaInput}
              onChange={(e) => setPdaInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && openSession()}
              placeholder="session pubkey"
            />
            <button onClick={openSession}>Open</button>
          </div>
          {error && <p className="hint error">{error}</p>}
          {recent && (
            <p className="hint">
              Last session: <code>{recent}</code>
            </p>
          )}
        </section>
      </div>
    </>
  );
}
