import { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { readOnlyProgram } from "../solana";
import { fetchTestListing, submitJoinRequest, type TestListing } from "../testListingApi";
import { useStudentAuth } from "../studentAuth";
import { createExamKeyEnvelope } from "../examKeyVault";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { ID_TYPE_LABEL } from "../idFormat";
import Icon from "../components/Icon";
import Skeleton from "../components/Skeleton";
import Stepper, { type Step } from "../components/Stepper";

const MIN_PASSPHRASE_LENGTH = 8;

const APPLICATION_STEPS: Step[] = [
  { key: "request", label: "Request" },
  { key: "pending", label: "Pending review" },
  { key: "registered", label: "Registered" },
];

export default function TestJoinConfirm() {
  const { pda } = useParams<{ pda: string }>();
  const navigate = useNavigate();
  const { student, loading: studentLoading } = useStudentAuth();
  const [listing, setListing] = useState<TestListing | null>(null);
  const [testName, setTestName] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);

  useEffect(() => {
    if (!pda) return;
    setLoading(true);
    Promise.all([
      fetchTestListing(pda).catch(() => null),
      readOnlyProgram.account.testSession
        .fetch(new PublicKey(pda))
        .then((acc) => (acc as unknown as { name: string }).name)
        .catch(() => null),
    ])
      .then(([listingRow, name]) => {
        setListing(listingRow);
        setTestName(name);
      })
      .finally(() => setLoading(false));
  }, [pda]);

  useEffect(() => {
    if (!studentLoading && !student) navigate("/student/login");
  }, [studentLoading, student, navigate]);

  if (!pda) return null;

  if (loading || studentLoading) {
    return (
      <section className="card">
        <Skeleton height={24} width={220} />
      </section>
    );
  }

  if (!student) return null;

  const handleSubmit = async () => {
    setError(null);
    if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
      setError(`Choose an exam passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`);
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setError("Passphrases don't match.");
      return;
    }
    setSubmitting(true);
    try {
      // Generated and sealed entirely in this browser -- only the
      // encrypted envelope (never the passphrase, never the raw key)
      // reaches submitJoinRequest below. See examKeyVault.ts.
      const { envelope } = await createExamKeyEnvelope(passphrase, student.id, pda);
      await submitJoinRequest(pda, envelope);
      navigate("/student/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "request failed");
    } finally {
      setSubmitting(false);
    }
  };

  const title = listing?.title ?? testName ?? pda;

  return (
    <section className="card">
      <h2>Confirm your request</h2>
      <Stepper steps={APPLICATION_STEPS} activeIndex={0} />

      <div className="test-detail-layout">
        <div className="test-detail-main">
          <h3 style={{ marginTop: 0 }}>{title}</h3>
          {listing?.creatorOrgName && <p className="hint">{listing.creatorOrgName}</p>}
          {listing?.description && <p>{listing.description}</p>}
          {listing?.eligibility && (
            <>
              <p style={{ fontWeight: 700, fontSize: "0.85rem", marginBottom: 4 }}>Eligibility</p>
              <p className="hint">{listing.eligibility}</p>
            </>
          )}

          <p style={{ fontWeight: 700, fontSize: "0.85rem", margin: "16px 0 4px" }}>Your details</p>
          <p className="hint" style={{ marginBottom: 10 }}>
            Reused from your student account -- reviewed here, not re-entered.
          </p>
          <KeyValueList>
            <KeyValueRow label="Student name">{student.fullName}</KeyValueRow>
            <KeyValueRow label="Guardian name">{student.guardianName}</KeyValueRow>
            <KeyValueRow label={ID_TYPE_LABEL[student.idType]}>{student.idNumber}</KeyValueRow>
            <KeyValueRow label="Email">{student.email}</KeyValueRow>
            <KeyValueRow label="Phone">{student.mobile}</KeyValueRow>
          </KeyValueList>

          <p style={{ fontWeight: 700, fontSize: "0.85rem", margin: "16px 0 4px" }}>Set your exam passphrase</p>
          <p className="hint" style={{ marginBottom: 10 }}>
            This is separate from your account password -- it protects the signing key you'll use to answer this
            specific exam. It's created and sealed in your browser right now; DecExam never sees it, and there is no
            way to recover it if you forget it. Write it down somewhere safe.
          </p>
          <div className="reg-form-grid" style={{ gridTemplateColumns: "1fr" }}>
            <div className="reg-field">
              <label htmlFor="exam-passphrase">Exam passphrase</label>
              <div className="password-field">
                <input
                  id="exam-passphrase"
                  type={showPassphrase ? "text" : "password"}
                  autoComplete="new-password"
                  value={passphrase}
                  disabled={submitting}
                  onChange={(e) => setPassphrase(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassphrase((v) => !v)}
                  aria-label={showPassphrase ? "Hide passphrase" : "Show passphrase"}
                  tabIndex={-1}
                >
                  <Icon name={showPassphrase ? "eyeOff" : "eye"} size={16} />
                </button>
              </div>
            </div>
            <div className="reg-field">
              <label htmlFor="exam-passphrase-confirm">Confirm passphrase</label>
              <input
                id="exam-passphrase-confirm"
                type={showPassphrase ? "text" : "password"}
                autoComplete="new-password"
                value={confirmPassphrase}
                disabled={submitting}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="test-detail-sidebar">
          <div className="test-detail-sidebar-card">
            {listing?.capacitySeats !== null && listing?.capacitySeats !== undefined && (
              <KeyValueList>
                <KeyValueRow label="Available seats">{listing.capacitySeats}</KeyValueRow>
              </KeyValueList>
            )}
            {error && <p className="hint error">{error}</p>}
            <div className="row wrap" style={{ marginTop: 12 }}>
              <button onClick={handleSubmit} disabled={submitting} style={{ width: "100%" }}>
                {submitting ? "Submitting..." : "Request to join"}
              </button>
            </div>
            <Link to="/student/dashboard" className="hint" style={{ display: "block", marginTop: 10, textAlign: "center" }}>
              Cancel and go back
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
