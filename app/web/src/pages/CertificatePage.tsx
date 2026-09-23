import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import CopyableMono from "../components/CopyableMono";
import { DEFAULT_PASS_PERCENT, formatExamDateTime, gradeFor } from "../grading";
import { useLog } from "../log";
import { describeError, certificatePda, readOnlyProgram } from "../solana";
import { deriveStudentKeypair, fetchRegistration, listRegistrations, type StudentRegistrationAccount } from "../rollNumber";
import {
  downloadBlob,
  embedCertificatePda,
  extractCertificatePda,
  renderCertificateJpeg,
  renderCertificatePng,
  type CertificateImageData,
} from "../certificateImage";
import { fetchCreatorBrand, type CreatorBrand } from "../creatorApi";
import { brandLogoUrl } from "../brandLogo";
import { cached } from "../chainCache";
import type { CertificateAccount } from "../hooks";
import { displayRoll, fetchRollLabels, resolveRollInput, type RollLabelMap } from "../rollLabels";
import { qrMatrix, qrSvgPath, qrViewBoxSize } from "../qrCode";
import { buildCertificateVerifyUrl, parseCertificateLink } from "../certificateLink";
import { decodeQrFromImage } from "../qrDecode";

// Pulls in jsQR and the camera loop only when someone actually scans --
// most visitors to this page never do.
const QrScanner = lazy(() => import("../components/QrScanner"));

/**
 * Outcomes of verifying, and only of verifying. Camera failures live in
 * QrScanner's own local state -- folding them in here lets the panel
 * render a camera error after the scanner has already closed.
 *
 * `sessionPda` and `roll` are safe to render: they reached here only by
 * passing certificateLink.ts's base58 and roll-label alphabets. Nothing
 * else from a scanned payload is ever shown.
 */
/** Refused before extractCertificatePda, which buffers the whole file. Matches questionImage.ts's own input cap. */
const MAX_VERIFY_FILE_BYTES = 20 * 1024 * 1024;

type VerifyState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "unreadable" }
  | { status: "invalid-pda" }
  | { status: "not-found"; pdaText: string }
  | { status: "qr-not-decexam" }
  | { status: "roll-unknown"; roll: string }
  | { status: "no-certificate"; roll: string; registered: boolean }
  | { status: "resolve-failed" }
  | {
      status: "verified";
      certificate: CertificateAccount;
      resolvedName: string | null;
      resolvedRoll: number | null;
      resolvedDisplayRoll: string | null;
      resolvedTestName: string | null;
      resolvedBrandName: string | null;
    };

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
  const [rollLabelMap, setRollLabelMap] = useState<RollLabelMap>({});
  const rollNumber = resolveRollInput(rollInput, rollLabelMap);
  const [resolving, setResolving] = useState(false);
  const [registration, setRegistration] = useState<StudentRegistrationAccount | null>(null);
  const [candidatePubkey, setCandidatePubkey] = useState<PublicKey | null>(null);
  const [certificate, setCertificate] = useState<CertificateAccount | null>(null);
  const [testName, setTestName] = useState<string | null>(null);
  const [creatorWallet, setCreatorWallet] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [downloading, setDownloading] = useState<"png" | "jpeg" | null>(null);
  const [verify, setVerify] = useState<VerifyState>({ status: "idle" });
  // Held in state, not just fetched at download time, because the
  // on-screen card now shows the creator's letterhead too -- the card and
  // the downloaded file are meant to be the same document.
  const [brand, setBrand] = useState<CreatorBrand | null>(null);
  const [scanOpen, setScanOpen] = useState(false);

  useEffect(() => {
    if (!sessionPda) return;
    cached(`roll-labels:${sessionPda.toBase58()}`, 30_000, () => fetchRollLabels(sessionPda))
      .then(setRollLabelMap)
      .catch(() => {});
  }, [sessionPda]);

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

  /**
   * The exam's name, for the certificate to say what it certifies.
   *
   * `Certificate` deliberately carries no name of its own -- it stores
   * only the session pubkey -- so this is a separate read of the
   * `TestSession`. Keyed on the session alone, not the roll number, so
   * switching candidates doesn't re-fetch it, and failure is silent: a
   * session closed with `close_session` no longer has an account, while
   * its certificates stay valid and verifiable, and one of those must
   * still render.
   */
  useEffect(() => {
    setTestName(null);
    setCreatorWallet(null);
    if (!sessionPda) return;
    let cancelled = false;
    readOnlyProgram.account.testSession
      .fetch(sessionPda)
      .then((acc) => {
        const typed = acc as unknown as { name?: string; authority?: PublicKey };
        const name = typed.name?.trim();
        if (!cancelled && name) setTestName(name);
        // The creator's wallet -- what handleDownload looks the brand up
        // by (fetchCreatorBrand keys on it). Previously discarded here
        // entirely; now captured the same best-effort way testName is.
        if (!cancelled && typed.authority) setCreatorWallet(typed.authority.toBase58());
      })
      .catch(() => {
        // Closed or unreadable session -- the certificate renders without it.
      });
    return () => {
      cancelled = true;
    };
  }, [sessionPda]);

  useEffect(() => {
    setBrand(null);
    if (!creatorWallet) return;
    let cancelled = false;
    cached(`creator-brand:${creatorWallet}`, 5 * 60_000, () => fetchCreatorBrand(creatorWallet))
      .then((b) => {
        if (!cancelled) setBrand(b);
      })
      .catch(() => {
        // An unbranded certificate is the correct fallback, not an error.
      });
    return () => {
      cancelled = true;
    };
  }, [creatorWallet]);

  const percent =
    certificate && certificate.questionCount > 0
      ? Math.round((certificate.score / certificate.questionCount) * 100)
      : null;

  /**
   * The letter grade, from grading.ts's fixed seven-band scale.
   *
   * `DEFAULT_PASS_PERCENT` rather than the session's configured pass mark
   * on purpose: that mark is a teacher-side localStorage preference
   * (grading.ts's loadPassPercent), so a student's browser -- or anyone
   * checking a certificate later -- simply cannot see it. Verified across
   * 0-100%, gradeFor(p, 40) is identical to the pure band scale, so this
   * is the standard result everywhere. The one divergence: a teacher who
   * raises their pass mark above 40% sees F on their own result sheet for
   * 40-49% where the certificate says E.
   */
  const grade = percent === null ? null : gradeFor(percent, DEFAULT_PASS_PERCENT);

  /**
   * Where this certificate's QR points. Absolute, because the code is
   * scanned off paper by a phone that has no current page to be relative
   * to. Built here rather than in certificateImage.ts so that module
   * stays free of `window`.
   */
  const verifyUrl =
    sessionPda && registration
      ? buildCertificateVerifyUrl(
          window.location.origin,
          sessionPda.toBase58(),
          displayRoll(registration.rollNumber, rollLabelMap)
        )
      : null;

  const qr = useMemo(() => (verifyUrl ? qrMatrix(verifyUrl) : null), [verifyUrl]);

  const handleDownload = async (format: "png" | "jpeg") => {
    if (!certificate || !registration || !candidatePubkey || !sessionPda) return;
    setDownloading(format);
    try {
      // Still awaited rather than read straight off `brand` state:
      // creatorWallet only resolves after a separate chain fetch, so a
      // click in the first moments on the page would otherwise race it
      // and silently download an unbranded certificate. cached() makes
      // this free once the effect above has already resolved it.
      const resolvedBrand: CreatorBrand | null = creatorWallet
        ? await cached(`creator-brand:${creatorWallet}`, 5 * 60_000, () => fetchCreatorBrand(creatorWallet)).catch(() => null)
        : null;
      const data: CertificateImageData = {
        studentName: registration.name,
        testName: testName ?? undefined,
        rollNumber: registration.rollNumber,
        displayRoll: displayRoll(registration.rollNumber, rollLabelMap),
        score: certificate.score,
        questionCount: certificate.questionCount,
        sessionPda: sessionPda.toBase58(),
        candidatePda: candidatePubkey.toBase58(),
        issuedAt: new Date(certificate.issuedAt.toNumber() * 1000),
        brandName: resolvedBrand?.brandName,
        brandLogoUrl: brandLogoUrl(resolvedBrand?.brandLogoUri),
        grade,
        verifyUrl,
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

  /**
   * Everything after "we have a certificate address": fetch it, then
   * best-effort enrich it with a name, test and brand. Shared by all
   * three ways in -- an embedded address in a downloaded file, a QR
   * decoded from a photo, and a live camera scan -- so a certificate
   * verifies identically however it arrived.
   */
  const verifyCertificateAddress = async (certPda: PublicKey, pdaText: string, rollHint?: number) => {
    let cert: CertificateAccount;
    try {
      cert = (await readOnlyProgram.account.certificate.fetch(certPda)) as unknown as CertificateAccount;
    } catch (err) {
      // Anchor throws a plain Error for a genuinely absent account, which
      // is a real answer ("no such certificate"), while an RPC or network
      // failure means we simply don't know. Same discrimination as
      // rollNumber.ts's fetchRegistrationOrThrow -- without it, an
      // offline phone confidently reports a valid certificate as forged.
      if (err instanceof Error && /does not exist/i.test(err.message)) {
        setVerify({ status: "not-found", pdaText });
      } else {
        setVerify({ status: "resolve-failed" });
      }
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
      // The exam's name, so a verified certificate says what it is for
      // rather than only which pubkey it belongs to. Same best-effort
      // treatment as the roster lookup below: a closed session has no
      // account left, and verification does not depend on it.
      let resolvedTestName: string | null = null;
      // The creator's brand name, resolved the same way handleDownload's
      // wallet-keyed lookup works -- but this session's TestSession fetch
      // is already inside its own try/catch below, so the wallet is
      // captured into a local rather than component state (this path
      // doesn't reuse the normal path's effects at all).
      let resolvedAuthority: PublicKey | null = null;
      try {
        const session = await readOnlyProgram.account.testSession.fetch(cert.testSession);
        const typed = session as unknown as { name?: string; authority?: PublicKey };
        resolvedTestName = typed.name?.trim() || null;
        resolvedAuthority = typed.authority ?? null;
      } catch {
        // Session closed or unreadable -- verification still stands.
      }
      let resolvedDisplayRoll: string | null = null;
      try {
        // This certificate's own session, not necessarily the one this page
        // was opened for -- "verify" accepts any certificate from any test,
        // so its roll labels have to be fetched fresh here rather than
        // reused from the page-level `rollLabelMap` state.
        const labels = await fetchRollLabels(cert.testSession).catch(() => ({}) as RollLabelMap);
        if (rollHint !== undefined) {
          // The QR already told us the roll, so confirm that one rather
          // than deriving a keypair for every student on the roster --
          // that scan is ~150 SHA-256 + ed25519 derivations for a class
          // of 150, and it runs while someone stares at "Checking...".
          const kp = await deriveStudentKeypair(cert.testSession, rollHint);
          if (kp.publicKey.equals(cert.candidate)) {
            const entry = await fetchRegistration(cert.testSession, rollHint);
            resolvedName = entry?.name ?? null;
            resolvedRoll = rollHint;
            resolvedDisplayRoll = displayRoll(rollHint, labels);
          }
        }
        if (resolvedRoll === null) {
          const roster = await listRegistrations(cert.testSession);
          for (const entry of roster) {
            const kp = await deriveStudentKeypair(cert.testSession, entry.rollNumber);
            if (kp.publicKey.equals(cert.candidate)) {
              resolvedName = entry.name;
              resolvedRoll = entry.rollNumber;
              resolvedDisplayRoll = displayRoll(entry.rollNumber, labels);
              break;
            }
          }
        }
      } catch {
        // Roster resolution is a bonus, not required for verification itself.
      }

      // Its own try/catch, deliberately separate from the two above: a
      // brand-lookup failure must never downgrade a certificate that has
      // otherwise genuinely verified against the chain.
      let resolvedBrandName: string | null = null;
      if (resolvedAuthority) {
        try {
          const wallet = resolvedAuthority.toBase58();
          const brand = await cached(`creator-brand:${wallet}`, 5 * 60_000, () => fetchCreatorBrand(wallet));
          resolvedBrandName = brand.brandName;
        } catch {
          // No brand, or the lookup failed -- verification still stands.
        }
      }

      setVerify({
        status: "verified",
        certificate: cert,
        resolvedName,
        resolvedRoll,
        resolvedDisplayRoll,
        resolvedTestName,
        resolvedBrandName,
      });
  };

  /**
   * A decoded QR payload -> a verified certificate.
   *
   * The payload is untrusted: it came off a piece of paper anyone could
   * have printed. It is parsed for identifiers and nothing else -- never
   * navigated to, never rendered, and never echoed back in an error,
   * which would turn this panel into a phishing surface.
   */
  const verifyFromQrPayload = async (payload: string) => {
    setVerify({ status: "checking" });
    const link = parseCertificateLink(payload);
    if (!link) {
      setVerify({ status: "qr-not-decexam" });
      return;
    }

    let linkSession: PublicKey;
    try {
      linkSession = new PublicKey(link.sessionPda);
    } catch {
      setVerify({ status: "qr-not-decexam" });
      return;
    }

    try {
      // The QR carries the *display* roll, which may be a creator-assigned
      // label like "9A-07" rather than the number identity derives from.
      // A plain number resolves with no network at all; only a label
      // needs the map, and this cache key is byte-identical to the one
      // the page itself already uses, so scanning this page's own
      // certificate costs nothing extra.
      let roll = resolveRollInput(link.roll, null);
      if (roll === null) {
        const labels = await cached(`roll-labels:${link.sessionPda}`, 30_000, () => fetchRollLabels(linkSession));
        roll = resolveRollInput(link.roll, labels);
      }
      if (roll === null) {
        setVerify({ status: "roll-unknown", roll: link.roll });
        return;
      }

      const kp = await deriveStudentKeypair(linkSession, roll);
      const certAddress = certificatePda(linkSession, kp.publicKey);
      const registration = await fetchRegistration(linkSession, roll);
      try {
        await readOnlyProgram.account.certificate.fetch(certAddress);
      } catch (err) {
        if (err instanceof Error && /does not exist/i.test(err.message)) {
          setVerify({ status: "no-certificate", roll: link.roll, registered: !!registration });
          return;
        }
        setVerify({ status: "resolve-failed" });
        return;
      }
      await verifyCertificateAddress(certAddress, certAddress.toBase58(), roll);
    } catch (err) {
      log(`error: ${describeError(err)}`);
      setVerify({ status: "resolve-failed" });
    }
  };

  /**
   * One control for both kinds of image.
   *
   * A pristine download carries its certificate address spliced into the
   * file's bytes. A photo, scan or photocopy of a printout does not --
   * printing strips it -- so the QR is the fallback, and the only reason
   * a printed certificate is verifiable at all.
   */
  const handleVerifyFile = async (file: File) => {
    setVerify({ status: "checking" });
    try {
      // Checked before extractCertificatePda, which buffers the whole
      // file into memory.
      if (file.size > MAX_VERIFY_FILE_BYTES) {
        setVerify({ status: "unreadable" });
        return;
      }

      const pdaText = await extractCertificatePda(file);
      if (pdaText) {
        let certPda: PublicKey;
        try {
          certPda = new PublicKey(pdaText);
        } catch {
          setVerify({ status: "invalid-pda" });
          return;
        }
        await verifyCertificateAddress(certPda, pdaText);
        return;
      }

      const payload = await decodeQrFromImage(file);
      if (!payload) {
        setVerify({ status: "unreadable" });
        return;
      }
      await verifyFromQrPayload(payload);
    } catch (err) {
      log(`error: ${describeError(err)}`);
      setVerify({ status: "resolve-failed" });
    }
  };

  return (
    <>
      {/* No :pda at all (reached via /verify, not /session/:pda/certificate)
          is a real, supported case now, not an error -- someone with no
          specific certificate in mind still wants to verify one they were
          handed. An actual malformed :pda in the URL still needs saying,
          since that one really is a mistake (a bad link, a typo). */}
      {pda && !sessionPda && (
        <section className="card">
          <h2>Certificate</h2>
          <p className="hint error">that's not a valid test pubkey</p>
        </section>
      )}

      {sessionPda && (
        <>
      <section className="card">
        <h2>Certificate</h2>
        {/* Truncated + copyable, like every other pubkey in the app --
            a bare 44-character base58 run was the least readable thing
            in this card. */}
        <p className="hint">
          Test <CopyableMono value={sessionPda.toBase58()} />
        </p>
        {/* `field-inline`: the global `label` rule is
            `justify-content: space-between`, built for a full-width form
            row. In a 950px-wide card it threw the caption to the far left
            and the input to the far right -- 645px apart, measured -- so
            nothing visually tied the two together. */}
        <label className="field-inline">
          Roll number
          <input
            value={rollInput}
            onChange={(e) => setSearchParams(e.target.value ? { roll: e.target.value } : {})}
            placeholder="roll number"
            type="text"
          />
        </label>
        {resolving && <p className="hint">looking up...</p>}
        {!resolving && rollInput.trim() !== "" && rollNumber === null && (
          <p className="hint error">"{rollInput}" isn't registered for this test.</p>
        )}
        {!resolving && rollNumber !== null && !registration && (
          <p className="hint error">Roll number {displayRoll(rollNumber, rollLabelMap)} isn't registered for this test.</p>
        )}
      </section>

      {checked && registration && !certificate && (
        <section className="card">
          <p>
            No certificate has been issued yet for {registration.name} (Roll No.{" "}
            {displayRoll(registration.rollNumber, rollLabelMap)}) -- ask the authority to issue it from the
            dashboard once this submission is scored.
          </p>
        </section>
      )}

      {certificate && registration && candidatePubkey && (
        <section className="card certificate">
          {/* Mirrors certificateImage.ts's canvas layout zone for zone --
              letterhead, title, recipient, exam, result, verification,
              attestation -- so the page and the downloaded file read as
              the same document. Changing one without the other is the
              bug this structure exists to prevent. */}
          <div className="certificate-sheet">
            <div className="certificate-letterhead">
              {brandLogoUrl(brand?.brandLogoUri) && (
                /* On a white chip for the same reason the canvas uses one:
                   a creator's logo may be white (it has to work on dark
                   surfaces elsewhere) and would vanish into the parchment. */
                <span className="certificate-logo-chip">
                  <img src={brandLogoUrl(brand?.brandLogoUri) ?? undefined} alt="" />
                </span>
              )}
              <span className="certificate-brand-mark">{brand?.brandName?.trim() || "DecExam"}</span>
            </div>

            <p className="certificate-eyebrow">Certificate of Completion</p>
            <hr className="certificate-title-rule" />

            <p className="certificate-preamble">This is to certify that</p>
            <h2 className="certificate-name">{registration.name}</h2>
            <hr className="certificate-name-rule" />
            <p className="certificate-roll">Roll No. {displayRoll(registration.rollNumber, rollLabelMap)}</p>

            {/* What the certificate actually certifies. Rendered only when
                the session account is still readable -- see the effect
                above -- since a certificate outlives its session. */}
            {testName && (
              <>
                <p className="certificate-context">has successfully completed</p>
                <p className="certificate-test-name">{testName}</p>
              </>
            )}

            <div className="certificate-result">
              <div className="certificate-result-cell">
                <span className="certificate-result-label">Score</span>
                <span className="certificate-result-value">
                  {certificate.score}/{certificate.questionCount}
                </span>
              </div>
              <div className="certificate-result-cell">
                <span className="certificate-result-label">Percentage</span>
                <span className="certificate-result-value">{percent}%</span>
              </div>
              {grade && (
                <div className="certificate-result-cell">
                  <span className="certificate-result-label">Grade</span>
                  <span className="certificate-result-value certificate-result-grade">{grade.grade}</span>
                  <span className="certificate-result-sub">{grade.label}</span>
                </div>
              )}
            </div>

            <div className="certificate-verify">
              <div className="certificate-verify-ids">
                <KeyValueList>
                  {/* Truncated with a copy button. These are identifiers to
                      compare and paste, never to read: at 43 and 44 characters
                      they were the widest thing on the certificate and pushed
                      the whole row to the edge of the card.

                      The *downloaded* certificate is unaffected -- it is drawn
                      on a canvas in certificateImage.ts, not captured from this
                      DOM, so the PNG/JPEG still carries both IDs in full, which
                      is what makes the file independently verifiable. */}
                  <KeyValueRow label="Test ID">
                    <CopyableMono value={sessionPda.toBase58()} />
                  </KeyValueRow>
                  <KeyValueRow label="Candidate">
                    <CopyableMono value={candidatePubkey.toBase58()} />
                  </KeyValueRow>
                  {/* toLocaleString() gave "9/4/2026, 12:19:15 PM": ambiguous
                      day/month outside the US, and second-precision nobody
                      needs on a certificate. */}
                  <KeyValueRow label="Issued">{formatExamDateTime(certificate.issuedAt.toNumber())}</KeyValueRow>
                </KeyValueList>
              </div>
              {qr && verifyUrl && (
                <figure className="certificate-qr">
                  {/* One path for the whole code rather than a rect per
                      module -- a version-6 code is 41x41, so this would
                      otherwise be ~800 DOM nodes. */}
                  <svg viewBox={`0 0 ${qrViewBoxSize(qr)} ${qrViewBoxSize(qr)}`} role="img" aria-label="QR code linking to this certificate">
                    <rect width={qrViewBoxSize(qr)} height={qrViewBoxSize(qr)} fill="#fff" />
                    <path d={qrSvgPath(qr)} fill="currentColor" />
                  </svg>
                  <figcaption>Scan to verify</figcaption>
                </figure>
              )}
            </div>

            <div className="certificate-attestation">
              <div className="certificate-signature">
                <hr />
                <span className="certificate-signature-caption">Authorised Signatory</span>
                <span className="certificate-signature-value">{brand?.brandName?.trim() || "DecExam"}</span>
              </div>
              <div className="certificate-seal" aria-hidden="true">
                <span>Verified</span>
                <span>On-chain</span>
              </div>
              <div className="certificate-signature">
                <hr />
                <span className="certificate-signature-caption">Date of Issue</span>
                <span className="certificate-signature-value">
                  {formatExamDateTime(certificate.issuedAt.toNumber())}
                </span>
              </div>
            </div>

            <p className="certificate-footer">Issued and verified on the Solana blockchain &middot; DecExam</p>
          </div>

          <div className="row wrap certificate-actions">
            <button type="button" disabled={!!downloading} onClick={() => handleDownload("png")}>
              {downloading === "png" ? "Rendering..." : "Download certificate (PNG)"}
            </button>
            <button type="button" disabled={!!downloading} onClick={() => handleDownload("jpeg")}>
              {downloading === "jpeg" ? "Rendering..." : "Download certificate (JPEG)"}
            </button>
          </div>
        </section>
      )}
        </>
      )}

      <section className="card">
        <h2>Verify a certificate</h2>
        <p className="hint">
          Upload a certificate downloaded from this app, or a photo of a printed one, or scan its QR code with a
          camera. Works for any candidate's certificate from any test{sessionPda ? ", not just the one above" : ""}.
          A downloaded file carries its certificate address in its own bytes; printing strips that, so a photo is
          read from the printed QR code instead. Either way the account is re-fetched from the chain rather than
          trusted from the image.
        </p>
        <div className="row wrap verify-inputs">
          {/* Deliberately still png/jpeg rather than image/*: iOS Safari
              transcodes HEIC to JPEG on upload precisely because JPEG is
              named here. Widening it would hand desktop browsers a HEIC
              that createImageBitmap can't decode. */}
          <input
            className="file-input"
            type="file"
            accept="image/png,image/jpeg"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleVerifyFile(file);
              e.target.value = "";
            }}
          />
          <button type="button" onClick={() => setScanOpen(true)}>
            Scan with camera
          </button>
        </div>

        {/* Mounted only while scanning, never with an `open` prop -- see
            QrScanner's own comment on why closing must be unmounting. */}
        {scanOpen && (
          <Suspense fallback={null}>
            <QrScanner
              onClose={() => setScanOpen(false)}
              onResult={(payload) => {
                setScanOpen(false);
                void verifyFromQrPayload(payload);
              }}
            />
          </Suspense>
        )}

        {verify.status === "checking" && (
          <p className="hint" style={{ marginTop: 12 }}>
            Checking...
          </p>
        )}
        {verify.status === "unreadable" && (
          <p className="hint error" style={{ marginTop: 12 }}>
            Couldn't read this image -- it carries no embedded verification data, and no QR code we could decode.
            If it's a photo of a printed certificate, try a sharper, straight-on shot with the whole QR square in
            frame.
          </p>
        )}
        {verify.status === "qr-not-decexam" && (
          <p className="hint error" style={{ marginTop: 12 }}>
            That QR code isn't a DecExam certificate link.
          </p>
        )}
        {verify.status === "roll-unknown" && (
          <p className="hint error" style={{ marginTop: 12 }}>
            This QR points at roll number {verify.roll}, which isn't registered for that test.
          </p>
        )}
        {verify.status === "no-certificate" && (
          <p className="hint error" style={{ marginTop: 12 }}>
            {verify.registered
              ? `No certificate has been issued yet for roll number ${verify.roll} on that test.`
              : `Roll number ${verify.roll} isn't registered for that test.`}
          </p>
        )}
        {verify.status === "resolve-failed" && (
          <p className="hint error" style={{ marginTop: 12 }}>
            Couldn't reach the chain to check this certificate. Check your connection and try again.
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
                  {verify.resolvedDisplayRoll !== null ? ` (Roll No. ${verify.resolvedDisplayRoll})` : ""}
                </KeyValueRow>
              )}
              {verify.resolvedTestName && <KeyValueRow label="Test">{verify.resolvedTestName}</KeyValueRow>}
              {verify.resolvedBrandName && <KeyValueRow label="Issued by">{verify.resolvedBrandName}</KeyValueRow>}
              <KeyValueRow label="Score">
                {verify.certificate.score}/{verify.certificate.questionCount} (
                {Math.round((verify.certificate.score / verify.certificate.questionCount) * 100)}%)
              </KeyValueRow>
              <KeyValueRow label="Test ID">
                <CopyableMono value={verify.certificate.testSession.toBase58()} />
              </KeyValueRow>
              <KeyValueRow label="Candidate">
                <CopyableMono value={verify.certificate.candidate.toBase58()} />
              </KeyValueRow>
              <KeyValueRow label="Issued">
                {formatExamDateTime(verify.certificate.issuedAt.toNumber())}
              </KeyValueRow>
            </KeyValueList>
          </div>
        )}
      </section>
    </>
  );
}
