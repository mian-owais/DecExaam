import Modal from "./Modal";
import Icon from "./Icon";
import { explorerUrl, shortenHex } from "../chain";

export type TxPhase =
  | { kind: "awaiting-wallet" }
  | { kind: "success"; txHashes: string[]; message: string }
  | { kind: "info"; message: string; txHashes?: string[] }
  | { kind: "error"; message: string };

/**
 * The transactions an action sent, each linked to the block explorer
 * where the network has one. A local node has none, so there the hash is
 * shown on its own rather than behind a dead link.
 */
function TxHashList({ txHashes }: { txHashes: string[] }) {
  if (txHashes.length === 0) return null;
  return (
    <ul className="modal-sig-list">
      {txHashes.map((hash) => {
        const url = explorerUrl(hash);
        return (
          <li key={hash}>
            <span className="mono" title={hash}>
              {shortenHex(hash, 10, 8)}
            </span>
            {url && (
              <a href={url} target="_blank" rel="noreferrer">
                View on Explorer
              </a>
            )}
          </li>
        );
      })}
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
      {phase?.kind === "success" && <TxHashList txHashes={phase.txHashes} />}

      {phase?.kind === "info" && (
        <div className="modal-status modal-status-info">
          <Icon name="info" size={20} />
          <p>{phase.message}</p>
        </div>
      )}
      {phase?.kind === "info" && phase.txHashes && <TxHashList txHashes={phase.txHashes} />}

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
