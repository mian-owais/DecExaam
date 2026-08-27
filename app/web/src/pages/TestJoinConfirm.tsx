import { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { readOnlyProgram } from "../solana";
import { fetchTestListing, submitJoinRequest, type TestListing } from "../testListingApi";
import { useStudentAuth } from "../studentAuth";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { ID_TYPE_LABEL } from "../idFormat";
import Skeleton from "../components/Skeleton";

export default function TestJoinConfirm() {
  const { pda } = useParams<{ pda: string }>();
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

  return (
    <section className="card" style={{ maxWidth: 520 }}>
      <h2>Confirm your request</h2>
      <p className="hint">Review your details below before requesting to join this test.</p>

      <KeyValueList>
        <KeyValueRow label="Test">{listing?.title ?? testName ?? pda}</KeyValueRow>
        <KeyValueRow label="Student name">{student.fullName}</KeyValueRow>
        <KeyValueRow label="Guardian name">{student.guardianName}</KeyValueRow>
        <KeyValueRow label={ID_TYPE_LABEL[student.idType]}>{student.idNumber}</KeyValueRow>
        <KeyValueRow label="Email">{student.email}</KeyValueRow>
        <KeyValueRow label="Phone">{student.mobile}</KeyValueRow>
      </KeyValueList>

      {error && <p className="hint error">{error}</p>}

      <div className="row wrap" style={{ marginTop: 12 }}>
        <button onClick={handleSubmit} disabled={submitting}>
          {submitting ? "Submitting..." : "Submit request"}
        </button>
        <Link to="/student/dashboard" className="landing-btn-outline landing-btn-sm">
          Cancel
        </Link>
      </div>
    </section>
  );
}
