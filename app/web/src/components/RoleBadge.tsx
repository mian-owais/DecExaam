import Badge, { type BadgeTone } from "./Badge";
import type { AccountRole } from "../studentApi";

const ROLE_LABEL: Record<AccountRole, string> = {
  candidate: "Candidate",
  editor: "Editor",
  admin: "Admin",
};

// Warning (amber), not danger/accent, for Admin -- it needs to read as
// "elevated privilege, pay attention" without borrowing the destructive-
// action red the rest of the app reserves for Delete/Reject.
const ROLE_TONE: Record<AccountRole, BadgeTone> = {
  candidate: "neutral",
  editor: "accent",
  admin: "warning",
};

export default function RoleBadge({ role }: { role: AccountRole }) {
  return <Badge tone={ROLE_TONE[role]}>{ROLE_LABEL[role]}</Badge>;
}
