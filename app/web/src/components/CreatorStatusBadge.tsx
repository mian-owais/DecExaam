import Badge, { type BadgeTone } from "./Badge";
import type { CreatorStatus } from "../creatorApi";

// A dedicated map, not StatusBadge's shared one -- "pending"/"approved"/
// "rejected" already exist there for join_requests.status with different
// labels ("Registered", etc.); reusing that map would show the wrong
// label the moment a creator status shares a string with a request
// status. Same reasoning RoleBadge.tsx already applies to AccountRole.
const LABEL: Record<CreatorStatus, string> = {
  unauthenticated: "Unauthenticated",
  none: "Not registered",
  pending: "Pending review",
  approved: "Approved",
  rejected: "Rejected",
  removed: "Removed",
};

const TONE: Record<CreatorStatus, BadgeTone> = {
  unauthenticated: "neutral",
  none: "neutral",
  pending: "warning",
  approved: "success",
  rejected: "danger",
  removed: "danger",
};

export default function CreatorStatusBadge({ status }: { status: CreatorStatus }) {
  return <Badge tone={TONE[status]}>{LABEL[status]}</Badge>;
}
