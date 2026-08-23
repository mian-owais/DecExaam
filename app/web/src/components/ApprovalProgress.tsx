import type { PublicKey } from "@solana/web3.js";
import Badge from "./Badge";

function shorten(base58: string): string {
  return `${base58.slice(0, 4)}...${base58.slice(-4)}`;
}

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
  connectedPubkey,
}: {
  label: string;
  signers: PublicKey[];
  approvals: PublicKey[];
  threshold: number;
  connectedPubkey: PublicKey | null;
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
          const approved = approvals.some((a) => a.equals(signer));
          const isYou = connectedPubkey ? signer.equals(connectedPubkey) : false;
          return (
            <li key={signer.toBase58()} className="approval-row">
              <span className="mono">
                {shorten(signer.toBase58())}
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
