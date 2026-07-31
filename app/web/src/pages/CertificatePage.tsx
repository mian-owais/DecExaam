import { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { useLog } from "../log";
import { describeError, certificatePda, readOnlyProgram } from "../solana";
import { deriveStudentKeypair, fetchRegistration, type StudentRegistrationAccount } from "../rollNumber";
import { downloadBlob, renderCertificatePng } from "../certificateImage";
import type { CertificateAccount } from "../hooks";

function parseRoll(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export default function CertificatePage() {
  const { pda } = useParams<{ pda: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { log } = useLog();

  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const rollInput = searchParams.get("roll") ?? "";
  const rollNumber = parseRoll(rollInput);
  const [resolving, setResolving] = useState(false);
  const [registration, setRegistration] = useState<StudentRegistrationAccount | null>(null);
  const [candidatePubkey, setCandidatePubkey] = useState<PublicKey | null>(null);
  const [certificate, setCertificate] = useState<CertificateAccount | null>(null);
  const [checked, setChecked] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    setRegistration(null);
    setCandidatePubkey(null);
    setCertificate(null);
    setChecked(false);
    if (!sessionPda || rollNumber === null) return;
    setResolving(true);
    Promise.all([deriveStudentKeypair(sessionPda, rollNumber), fetchRegistration(sessionPda, rollNumber)])
      .then(async ([kp, reg]) => {
        setCandidatePubkey(kp.publicKey);
        setRegistration(reg);
        if (!reg) return;
        try {
          const acc = await readOnlyProgram.account.certificate.fetch(certificatePda(sessionPda, kp.publicKey));
          setCertificate(acc as unknown as CertificateAccount);
        } catch {
          setCertificate(null);
        } finally {
          setChecked(true);
        }
      })
      .catch((err) => log(`error: ${describeError(err)}`))
      .finally(() => setResolving(false));
  }, [sessionPda, rollNumber, log]);

  const handleDownload = async () => {
    if (!certificate || !registration || !candidatePubkey || !sessionPda) return;
    setDownloading(true);
    try {
      const blob = await renderCertificatePng({
        studentName: registration.name,
        rollNumber: registration.rollNumber,
        score: certificate.score,
        questionCount: certificate.questionCount,
        sessionPda: sessionPda.toBase58(),
        candidatePda: candidatePubkey.toBase58(),
        issuedAt: new Date(certificate.issuedAt.toNumber() * 1000),
      });
      const safeName = registration.name.trim().replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "certificate";
      downloadBlob(blob, `decexam-certificate-${safeName}-roll${registration.rollNumber}.png`);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setDownloading(false);
    }
  };

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Certificate</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <h2>Certificate</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        <label>
          Roll number
          <input
            value={rollInput}
            onChange={(e) => setSearchParams(e.target.value ? { roll: e.target.value } : {})}
            placeholder="roll number"
            type="number"
            min={1}
          />
        </label>
        {resolving && <p className="hint">looking up...</p>}
        {!resolving && rollNumber !== null && !registration && (
          <p className="hint error">Roll number {rollNumber} isn't registered for this test.</p>
        )}
      </section>

      {checked && registration && !certificate && (
        <section className="card">
          <p>
            No certificate has been issued yet for {registration.name} (Roll No. {registration.rollNumber}) -- ask
            the authority to issue it from the dashboard once this submission is scored.
          </p>
        </section>
      )}

      {certificate && registration && candidatePubkey && (
        <section className="card certificate">
          <div className="certificate-ornament" aria-hidden="true" />
          <p className="certificate-eyebrow">Certificate of Completion</p>
          <h2 className="certificate-name">{registration.name}</h2>
          <p className="hint">Roll No. {registration.rollNumber}</p>
          <div className="score-hero">
            <span className="score-hero-value">
              {certificate.score}
              <span className="score-hero-total">/{certificate.questionCount}</span>
            </span>
            <Badge tone={certificate.score === certificate.questionCount ? "success" : "accent"}>
              {Math.round((certificate.score / certificate.questionCount) * 100)}%
            </Badge>
          </div>
          <KeyValueList>
            <KeyValueRow label="Test session">
              <span className="mono">{sessionPda.toBase58()}</span>
            </KeyValueRow>
            <KeyValueRow label="Candidate">
              <span className="mono">{candidatePubkey.toBase58()}</span>
            </KeyValueRow>
            <KeyValueRow label="Issued">{new Date(certificate.issuedAt.toNumber() * 1000).toLocaleString()}</KeyValueRow>
          </KeyValueList>
          <p className="hint" style={{ marginTop: 12 }}>
            This is a lightweight on-chain completion record, not a tradeable token -- it can't be bought, sold, or
            transferred. Anyone can independently confirm it by fetching this exact account on-chain.
          </p>
          <button type="button" disabled={downloading} onClick={handleDownload} style={{ marginTop: 12 }}>
            {downloading ? "Rendering..." : "Download certificate (PNG)"}
          </button>
        </section>
      )}
    </>
  );
}
