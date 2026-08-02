import { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { useLog } from "../log";
import { describeError, certificatePda, readOnlyProgram } from "../solana";
import { deriveStudentKeypair, fetchRegistration, listRegistrations, type StudentRegistrationAccount } from "../rollNumber";
import {
  downloadBlob,
  embedCertificatePda,
  extractCertificatePda,
  renderCertificateJpeg,
  renderCertificatePng,
} from "../certificateImage";
import type { CertificateAccount } from "../hooks";

type VerifyState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "no-metadata" }
  | { status: "invalid-pda" }
  | { status: "not-found"; pdaText: string }
  | {
      status: "verified";
      certificate: CertificateAccount;
      resolvedName: string | null;
      resolvedRoll: number | null;
    };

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
  const [downloading, setDownloading] = useState<"png" | "jpeg" | null>(null);
  const [verify, setVerify] = useState<VerifyState>({ status: "idle" });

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

  const handleDownload = async (format: "png" | "jpeg") => {
    if (!certificate || !registration || !candidatePubkey || !sessionPda) return;
    setDownloading(format);
    try {
      const data = {
        studentName: registration.name,
        rollNumber: registration.rollNumber,
        score: certificate.score,
        questionCount: certificate.questionCount,
        sessionPda: sessionPda.toBase58(),
        candidatePda: candidatePubkey.toBase58(),
        issuedAt: new Date(certificate.issuedAt.toNumber() * 1000),
      };
      const blob = format === "png" ? await renderCertificatePng(data) : await renderCertificateJpeg(data);
      const embedded = await embedCertificatePda(blob, certificatePda(sessionPda, candidatePubkey).toBase58());
      const safeName = registration.name.trim().replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "certificate";
      const ext = format === "png" ? "png" : "jpg";
      downloadBlob(embedded, `decexam-certificate-${safeName}-roll${registration.rollNumber}.${ext}`);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setDownloading(null);
    }
  };

  const handleVerifyFile = async (file: File) => {
    setVerify({ status: "checking" });
    try {
      const pdaText = await extractCertificatePda(file);
      if (!pdaText) {
        setVerify({ status: "no-metadata" });
        return;
      }
      let certPda: PublicKey;
      try {
        certPda = new PublicKey(pdaText);
      } catch {
        setVerify({ status: "invalid-pda" });
        return;
      }

      let cert: CertificateAccount;
      try {
        cert = (await readOnlyProgram.account.certificate.fetch(certPda)) as unknown as CertificateAccount;
      } catch {
        setVerify({ status: "not-found", pdaText });
        return;
      }

      // Best-effort: re-derive every registered student's identity for this
      // certificate's session and see which one matches the certificate's
      // candidate pubkey, so the result can show a name instead of just a
      // pubkey -- this is the same derivation used everywhere else in the
      // app, so a match here is as strong a proof of identity as the
      // roll-number flow itself.
      let resolvedName: string | null = null;
      let resolvedRoll: number | null = null;
      try {
        const roster = await listRegistrations(cert.testSession);
        for (const entry of roster) {
          const kp = await deriveStudentKeypair(cert.testSession, entry.rollNumber);
          if (kp.publicKey.equals(cert.candidate)) {
            resolvedName = entry.name;
            resolvedRoll = entry.rollNumber;
            break;
          }
        }
      } catch {
        // Roster resolution is a bonus, not required for verification itself.
      }

      setVerify({ status: "verified", certificate: cert, resolvedName, resolvedRoll });
    } catch (err) {
      log(`error: ${describeError(err)}`);
      setVerify({ status: "idle" });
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
          <div className="certificate-brand">
            <p className="certificate-brand-name">DecExam</p>
            <p className="certificate-brand-tagline">Decentralized exams, verified on-chain.</p>
          </div>
          <div className="row wrap" style={{ marginTop: 12 }}>
            <button type="button" disabled={!!downloading} onClick={() => handleDownload("png")}>
              {downloading === "png" ? "Rendering..." : "Download certificate (PNG)"}
            </button>
            <button type="button" disabled={!!downloading} onClick={() => handleDownload("jpeg")}>
              {downloading === "jpeg" ? "Rendering..." : "Download certificate (JPEG)"}
            </button>
          </div>
        </section>
      )}

      <section className="card">
        <h2>Verify a certificate</h2>
        <p className="hint">
          Upload a certificate downloaded from this app (PNG or JPEG). The on-chain certificate address is embedded
          in the file itself, so this works for any candidate's certificate from any session -- not just the one
          above -- and verification re-fetches the account directly from the chain rather than trusting the image.
        </p>
        <input
          type="file"
          accept="image/png,image/jpeg"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleVerifyFile(file);
            e.target.value = "";
          }}
        />

        {verify.status === "checking" && (
          <p className="hint" style={{ marginTop: 12 }}>
            Checking...
          </p>
        )}
        {verify.status === "no-metadata" && (
          <p className="hint error" style={{ marginTop: 12 }}>
            This doesn't look like a DecExam certificate -- no embedded verification data was found in the file.
          </p>
        )}
        {verify.status === "invalid-pda" && (
          <p className="hint error" style={{ marginTop: 12 }}>
            The embedded data in this file isn't a valid Solana address.
          </p>
        )}
        {verify.status === "not-found" && (
          <div className="verify-hero verify-hero-bad" style={{ marginTop: 12 }}>
            <span className="verify-hero-icon">✗</span>
            <div>
              <p className="verify-hero-title">Not found on-chain</p>
              <p className="hint" style={{ margin: 0 }}>
                No certificate account exists at <span className="mono">{verify.pdaText}</span> -- this file may
                have been altered, forged, or issued on a different cluster.
              </p>
            </div>
          </div>
        )}
        {verify.status === "verified" && (
          <div style={{ marginTop: 12 }}>
            <div className="verify-hero verify-hero-ok">
              <span className="verify-hero-icon">✓</span>
              <div>
                <p className="verify-hero-title">Verified</p>
                <p className="hint" style={{ margin: 0 }}>
                  This certificate account exists on-chain with exactly this data.
                </p>
              </div>
            </div>
            <KeyValueList>
              {verify.resolvedName && (
                <KeyValueRow label="Student">
                  {verify.resolvedName}
                  {verify.resolvedRoll !== null ? ` (Roll No. ${verify.resolvedRoll})` : ""}
                </KeyValueRow>
              )}
              <KeyValueRow label="Score">
                {verify.certificate.score}/{verify.certificate.questionCount} (
                {Math.round((verify.certificate.score / verify.certificate.questionCount) * 100)}%)
              </KeyValueRow>
              <KeyValueRow label="Test session">
                <span className="mono">{verify.certificate.testSession.toBase58()}</span>
              </KeyValueRow>
              <KeyValueRow label="Candidate">
                <span className="mono">{verify.certificate.candidate.toBase58()}</span>
              </KeyValueRow>
              <KeyValueRow label="Issued">
                {new Date(verify.certificate.issuedAt.toNumber() * 1000).toLocaleString()}
              </KeyValueRow>
            </KeyValueList>
          </div>
        )}
      </section>
    </>
  );
}
