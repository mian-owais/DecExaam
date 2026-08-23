import Modal from "./Modal";
import Icon from "./Icon";
import { explorerUrl } from "../solana";

export type TxPhase =
  | { kind: "awaiting-wallet" }
  | { kind: "success"; signatures: string[]; message: string }
  | { kind: "info"; message: string; signatures?: string[] }
  | { kind: "error"; message: string };

function shortenSig(sig: string): string {
  return `${sig.slice(0, 8)}...${sig.slice(-8)}`;
}

function SignatureList({ signatures }: { signatures: string[] }) {
  if (signatures.length === 0) return null;
  return (
    <ul className="modal-sig-list">
      {signatures.map((sig) => (
        <li key={sig}>
          <span className="mono">{shortenSig(sig)}</span>
          <a href={explorerUrl(sig)} target="_blank" rel="noreferrer">
            View on Explorer
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * Every mutating action on the session dashboard funnels through this --
 * before this existed, actions fired straight to `.rpc()`/`sendInBatches()`
 * with only a toast on completion and no visibility into what was about to
 * happen or a way to actually see the resulting transaction.
 */
export default function TransactionModal({
  open,
  onClose,
  title,
  summary,
  phase,
  onRetry,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  summary: string[];
  phase: TxPhase | null;
  onRetry?: () => void;
}) {
  const dismissible = phase?.kind !== "awaiting-wallet";

  return (
    <Modal open={open} onClose={onClose} title={title} dismissible={dismissible}>
      <p className="modal-eyebrow">This transaction will:</p>
      <ul className="modal-summary">
        {summary.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>

      {(!phase || phase.kind === "awaiting-wallet") && (
        <div className="modal-status">
          <span className="modal-spinner" aria-hidden="true" />
          <p>Confirm the transaction in your wallet...</p>
        </div>
      )}

      {phase?.kind === "success" && (
        <div className="modal-status modal-status-success">
          <Icon name="check" size={20} />
          <p>{phase.message}</p>
        </div>
      )}
      {phase?.kind === "success" && <SignatureList signatures={phase.signatures} />}

      {phase?.kind === "info" && (
        <div className="modal-status modal-status-info">
          <Icon name="info" size={20} />
          <p>{phase.message}</p>
        </div>
      )}
      {phase?.kind === "info" && phase.signatures && <SignatureList signatures={phase.signatures} />}

      {phase?.kind === "error" && (
        <div className="modal-status modal-status-error">
          <Icon name="alert" size={20} />
          <p>{phase.message}</p>
        </div>
      )}

      <div className="modal-actions">
        {phase?.kind === "error" && onRetry && <button onClick={onRetry}>Try again</button>}
        {dismissible && (
          <button type="button" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    </Modal>
  );
}
