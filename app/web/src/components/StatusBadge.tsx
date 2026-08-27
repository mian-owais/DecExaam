import Badge from "./Badge";

/**
 * One canonical status -> {label, tone} map for every status string that
 * appears anywhere in the app -- the on-chain TestStatus enum (created /
 * unlocked / ended / completed, via solana.ts's statusLabel()) and the
 * database's join-request status (pending / approved / rejected /
 * registration_closed / cancelled, see db/schema.ts's RequestStatus). The
 * two sets never overlap, so one lookup table covers both call sites that
 * used to keep their own separate copies (StudentDashboard.tsx,
 * TeacherRegistrationRequests.tsx).
 */
const STATUS_MAP: Record<string, { label: string; tone: "neutral" | "success" | "danger" | "accent" | "warning" }> = {
  // On-chain TestStatus
  created: { label: "Registration open", tone: "accent" },
  unlocked: { label: "In progress", tone: "success" },
  ended: { label: "Ended", tone: "warning" },
  completed: { label: "Completed", tone: "neutral" },
  // join_requests.status
  pending: { label: "Pending", tone: "warning" },
  approved: { label: "Registered", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  registration_closed: { label: "Registration closed", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export default function StatusBadge({ status }: { status: string }) {
  const entry = STATUS_MAP[status] ?? { label: status, tone: "neutral" as const };
  return <Badge tone={entry.tone}>{entry.label}</Badge>;
}
