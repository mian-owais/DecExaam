import { useState } from "react";
import { sha256 } from "../solana";
import Icon from "./Icon";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Phase = "draft" | "committed";

/**
 * A genuinely working commit-reveal demo -- real SHA-256 via the browser's
 * Web Crypto API (the same `sha256()` helper the real app uses for the
 * answer-key commitment), not a simulated/canned result. Lets a visitor
 * commit an answer key, optionally edit it afterward, then reveal --
 * proving to themselves (not just being told) that a changed key no
 * longer matches its earlier commitment.
 */
export default function CommitRevealDemo() {
  const [answer, setAnswer] = useState("B, C, A, D");
  const [phase, setPhase] = useState<Phase>("draft");
  const [committedAnswer, setCommittedAnswer] = useState("");
  const [salt, setSalt] = useState<Uint8Array | null>(null);
  const [commitment, setCommitment] = useState("");
  const [matches, setMatches] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const tampered = phase === "committed" && answer !== committedAnswer;

  const handleCommit = async () => {
    setBusy(true);
    const s = crypto.getRandomValues(new Uint8Array(16));
    const hash = await sha256(new TextEncoder().encode(answer), s);
    setSalt(s);
    setCommittedAnswer(answer);
    setCommitment(toHex(hash));
    setMatches(null);
    setPhase("committed");
    setBusy(false);
  };

  const handleReveal = async () => {
    if (!salt) return;
    setBusy(true);
    const hash = await sha256(new TextEncoder().encode(answer), salt);
    setMatches(toHex(hash) === commitment);
    setBusy(false);
  };

  const handleReset = () => {
    setPhase("draft");
    setSalt(null);
    setCommitment("");
    setMatches(null);
  };

  return (
    <div className="landing-demo-card">
      <label className="landing-demo-label" htmlFor="demo-answer-key">
        Answer key
      </label>
      <input
        id="demo-answer-key"
        className="landing-demo-input mono"
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        disabled={busy}
      />

      {phase === "committed" && (
        <p className={`landing-demo-note ${tampered ? "landing-demo-note-warn" : ""}`}>
          {tampered
            ? "You've changed the answer key since committing -- click Reveal and watch verification fail."
            : "Committed. Try editing the answer key above, then Reveal, to see tampering get caught."}
        </p>
      )}

      {commitment && (
        <div className="landing-demo-hash">
          <span className="landing-demo-hash-label">sha256(answer key || salt)</span>
          <span className="landing-demo-hash-value mono">{commitment}</span>
        </div>
      )}

      <div className="landing-demo-actions">
        {phase === "draft" && (
          <button
            className="landing-btn-primary landing-btn-sm"
            onClick={handleCommit}
            disabled={busy || !answer.trim()}
          >
            Commit
          </button>
        )}
        {phase === "committed" && (
          <>
            <button className="landing-btn-primary landing-btn-sm" onClick={handleReveal} disabled={busy}>
              Reveal
            </button>
            <button className="landing-btn-outline landing-btn-sm" type="button" onClick={handleReset} disabled={busy}>
              Start over
            </button>
          </>
        )}
      </div>

      {matches !== null && (
        <div className={`landing-demo-result ${matches ? "landing-demo-result-ok" : "landing-demo-result-bad"}`}>
          <Icon name={matches ? "check" : "alert"} size={16} />
          {matches
            ? "Match -- the revealed answer key hashes to exactly the commitment made earlier."
            : "Mismatch -- this key does not hash to what was committed. This is exactly what an on-chain reveal would reject."}
        </div>
      )}
    </div>
  );
}
