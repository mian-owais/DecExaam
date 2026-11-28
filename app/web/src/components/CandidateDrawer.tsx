import { useEffect, useState } from "react";
import Modal from "./Modal";
import StatusBadge from "./StatusBadge";
import ActivityTimeline from "./ActivityTimeline";
import { KeyValueList, KeyValueRow } from "./KeyValue";
import { fetchAuditLog, type AuditEntry, type TeacherRequestRow } from "../testListingApi";
import { isLocalDev } from "../localDev";

/** Side-panel candidate profile -- opened from a row in TeacherRegistrationRequests.tsx's table. Same fields already fetched per row, plus that student's own activity on this test. */
export default function CandidateDrawer({
  row,
  testPda,
  onClose,
}: {
  row: TeacherRequestRow | null;
  testPda: string;
  onClose: () => void;
}) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);

  useEffect(() => {
    if (!row) return;
    setEntries(null);
    // The audit log lives in the API, which a local dev build does not have.
    if (isLocalDev) {
      setEntries([]);
      return;
    }
    fetchAuditLog(testPda, row.studentId)
      .then(setEntries)
      .catch(() => setEntries([]));
  }, [row, testPda]);

  return (
    <Modal open={!!row} onClose={onClose} title={row?.fullName ?? ""}>
      {row && (
        <>
          <div className="test-card-title-row" style={{ marginBottom: 12 }}>
            <span className="hint">Candidate</span>
            <StatusBadge status={row.status} />
          </div>

          <p style={{ fontWeight: 700, fontSize: "0.85rem", marginBottom: 6 }}>Personal information</p>
          <KeyValueList>
            <KeyValueRow label="Full name">{row.fullName}</KeyValueRow>
            <KeyValueRow label="Guardian">{row.guardianName}</KeyValueRow>
            <KeyValueRow label="ID number">{row.idNumberMasked}</KeyValueRow>
            <KeyValueRow label="Country">{row.countryResidence}</KeyValueRow>
          </KeyValueList>

          <p style={{ fontWeight: 700, fontSize: "0.85rem", margin: "16px 0 6px" }}>Contact & institution</p>
          <KeyValueList>
            <KeyValueRow label="Email">{row.email}</KeyValueRow>
            <KeyValueRow label="Mobile">{row.mobile}</KeyValueRow>
            <KeyValueRow label="Institution">{row.institution}</KeyValueRow>
          </KeyValueList>

          <p style={{ fontWeight: 700, fontSize: "0.85rem", margin: "16px 0 6px" }}>Activity</p>
          {entries === null ? <p className="hint">loading...</p> : <ActivityTimeline entries={entries} />}
        </>
      )}
    </Modal>
  );
}
