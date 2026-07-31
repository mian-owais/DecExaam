import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { useTestSessionState } from "../hooks";
import { useLog } from "../log";
import { answerKeyCommitment, bytesEqual } from "../answerKey";
import { describeError, statusLabel } from "../solana";
import { storage } from "../storage";
import type { Question } from "../questionTypes";

function toHex(bytes: number[] | Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Provenance = { signature: string; blockTime: number | null } | null;

export default function VerifyAnswerKey() {
  const { pda } = useParams<{ pda: string }>();
  const { connection } = useConnection();
  const { log } = useLog();

  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const { session } = useTestSessionState(sessionPda, null);
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [provenance, setProvenance] = useState<Provenance>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const [computedHex, setComputedHex] = useState<string | null>(null);

  useEffect(() => {
    setProvenance(null);
    if (!sessionPda) return;
    connection
      .getSignaturesForAddress(sessionPda, { limit: 1000 })
      .then((sigs) => {
        if (sigs.length === 0) return;
        // Newest-first; the oldest entry is the account's creation transaction.
        const oldest = sigs[sigs.length - 1];
        setProvenance({ signature: oldest.signature, blockTime: oldest.blockTime ?? null });
      })
      .catch(() => {
        // Best-effort provenance -- the hash check below is the real proof.
      });
  }, [sessionPda, connection]);

  useEffect(() => {
    setQuestions(null);
    if (!session?.isUnlocked) return;
    storage
      .get(session.questionsUri)
      .then((bytes) => setQuestions(JSON.parse(new TextDecoder().decode(bytes)) as Question[]))
      .catch((err) => log(`failed to load question paper: ${describeError(err)}`));
  }, [session, log]);

  useEffect(() => {
    setVerified(null);
    setComputedHex(null);
    if (!session?.keyRevealed) return;
    const table = session.revealedAnswerKey.map((q) => q.accepted.map((a) => new Uint8Array(a)));
    const salt = new Uint8Array(session.salt);
    answerKeyCommitment(table, salt).then((computed) => {
      setComputedHex(toHex(computed));
      setVerified(bytesEqual(computed, new Uint8Array(session.answerKeyCommitment)));
    });
  }, [session]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Verify answer key</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  if (!session) {
    return (
      <section className="card">
        <h2>Verify answer key</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        <p>loading (or this session doesn't exist)...</p>
      </section>
    );
  }

  const status = statusLabel(session.status);
  const commitmentHex = toHex(session.answerKeyCommitment);

  return (
    <>
      <section className="card">
        <h2>Verify answer key</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        <p className="hint">
          The answer key is committed as a one-way hash at test creation and only revealed after the exam window
          closes. The program has no instruction that can change the commitment before reveal -- this page lets
          anyone independently confirm that what was revealed really is what was committed, with nothing swapped in
          between.
        </p>
        <KeyValueList>
          <KeyValueRow label="Status">
            <Badge tone={session.keyRevealed ? "success" : "neutral"}>{status}</Badge>
          </KeyValueRow>
          <KeyValueRow label="Commitment (sha256)">
            <span className="mono">{commitmentHex}</span>
          </KeyValueRow>
          {provenance && (
            <KeyValueRow label="Committed at">
              <span className="mono">
                {provenance.blockTime ? new Date(provenance.blockTime * 1000).toLocaleString() : "unknown time"} (tx{" "}
                {provenance.signature.slice(0, 12)}...)
              </span>
            </KeyValueRow>
          )}
        </KeyValueList>
      </section>

      {!session.keyRevealed && (
        <section className="card">
          <p>
            The commitment above is fixed and public right now -- note it down. Once the authority reveals the
            answer key after the exam ends, come back here to confirm the revealed key hashes to exactly this value.
          </p>
        </section>
      )}

      {session.keyRevealed && (
        <section className="card">
          <div className={verified ? "verify-hero verify-hero-ok" : "verify-hero verify-hero-bad"}>
            <span className="verify-hero-icon">{verified ? "✓" : "✗"}</span>
            <div>
              <p className="verify-hero-title">
                {verified === null ? "Checking..." : verified ? "Verified" : "MISMATCH"}
              </p>
              <p className="hint" style={{ margin: 0 }}>
                {verified === null
                  ? "recomputing the commitment from the revealed key..."
                  : verified
                    ? "sha256(revealed key || salt) matches the commitment made before the test started."
                    : "the revealed key does not hash to the pre-test commitment -- do not trust these results."}
              </p>
            </div>
          </div>
          <KeyValueList>
            <KeyValueRow label="Salt">
              <span className="mono">{toHex(session.salt)}</span>
            </KeyValueRow>
            <KeyValueRow label="Recomputed hash">
              <span className="mono">{computedHex ?? "..."}</span>
            </KeyValueRow>
          </KeyValueList>

          {questions && (
            <div className="table-scroll" style={{ marginTop: 14 }}>
              <table>
                <tbody>
                  {questions.map((q, i) => (
                    <tr key={i}>
                      <td>Q{i + 1}</td>
                      <td>{q.prompt}</td>
                      <td className="mono">
                        {session.revealedAnswerKey[i]?.accepted.map((a) => toHex(a)).join(" or ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}
