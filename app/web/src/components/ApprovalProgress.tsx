import Badge from "./Badge";
import { shortenHex } from "../chain";
import { sameAddress } from "../sessionShape";

/**
 * Per-signer approve/pending breakdown -- `session.signers` was already
 * fetched but never rendered anywhere; the dashboard only ever showed the
 * aggregate "N / threshold" count, with no way to tell *who* still needs to
 * approve.
 */
export default function ApprovalProgress({
  label,
  signers,
  approvals,
  threshold,
  connectedAddress,
}: {
  label: string;
  signers: string[];
  approvals: string[];
  threshold: number;
  connectedAddress: string | null;
}) {
  return (
    <div className="approval-progress">
      <div className="approval-progress-head">
        <span>{label}</span>
        <span className="mono">
          {approvals.length} / {threshold}
        </span>
      </div>
      <ul className="approval-list">
        {signers.map((signer) => {
          const approved = approvals.some((a) => sameAddress(a, signer));
          const isYou = sameAddress(signer, connectedAddress);
          return (
            <li key={signer.toLowerCase()} className="approval-row">
              <span className="mono" title={signer}>
                {shortenHex(signer, 6, 4)}
                {isYou && <span className="approval-you"> (you)</span>}
              </span>
              <Badge tone={approved ? "success" : "neutral"}>{approved ? "Approved" : "Pending"}</Badge>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
