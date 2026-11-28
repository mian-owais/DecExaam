import { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { fetchSession, parseSessionId, shortenHex } from "../chain";
import { fetchTestListing, submitJoinRequest, type TestListing } from "../testListingApi";
import { useStudentAuth } from "../studentAuth";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { ID_TYPE_LABEL } from "../idFormat";
import Skeleton from "../components/Skeleton";
import Stepper, { type Step } from "../components/Stepper";

const APPLICATION_STEPS: Step[] = [
  { key: "request", label: "Request" },
  { key: "pending", label: "Pending review" },
  { key: "registered", label: "Registered" },
];

export default function TestJoinConfirm() {
  // The route parameter kept its name; it holds a session id, and
  // anything else is not a test.
  const { pda: rawPda } = useParams<{ pda: string }>();
  const pda = parseSessionId(rawPda);
  const navigate = useNavigate();
  const { student, loading: studentLoading } = useStudentAuth();
  const [listing, setListing] = useState<TestListing | null>(null);
  const [testName, setTestName] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pda) return;
    setLoading(true);
    Promise.all([
      fetchTestListing(pda).catch(() => null),
      fetchSession(pda)
        .then((acc) => acc?.name || null)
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

  if (!pda) {
    return (
      <section className="card">
        <h2>Confirm your request</h2>
        <p className="hint error">that's not a valid test link</p>
      </section>
    );
  }

  if (loading || studentLoading) {
    return (
      <section className="card">
        <Skeleton height={24} width={220} />
      </section>
    );
  }

  if (!student) return null;

  const handleSubmit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await submitJoinRequest(pda);
      navigate("/student/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "request failed");
    } finally {
      setSubmitting(false);
    }
  };

  const title = listing?.title ?? testName ?? `Test ${shortenHex(pda, 8, 6)}`;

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
