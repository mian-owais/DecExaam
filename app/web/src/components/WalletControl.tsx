import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import Icon from "./Icon";
import { useBalance } from "../hooks";
import { useLog } from "../log";
import { describeError } from "../solana";
import { CLUSTER } from "../rpcConfig";

const CLUSTER_LABEL: Record<string, string> = {
  "mainnet-beta": "Solana Mainnet",
  devnet: "Solana Devnet",
  testnet: "Solana Testnet",
  localnet: "Local Validator",
};

function shorten(address: string): string {
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}

/**
 * Replaces wallet-adapter-react-ui's own WalletMultiButton in the topbar
 * specifically -- every other page that still renders WalletMultiButton
 * directly (CreatorLogin.tsx, CreatorHome.tsx, CreatorDashboard.tsx,
 * App.tsx) is untouched, and the "choose a wallet" step itself is still
 * that same library flow (useWalletModal below), so the actual
 * connect/adapter-selection logic never changes. Once connected, this
 * renders its own trigger + dropdown instead of the library's, so
 * identity, balance, network and actions read as one unit instead of the
 * two separately-styled chips this replaces (WalletMultiButton +
 * WalletCard.tsx, now retired).
 */
export default function WalletControl() {
  const { publicKey, connected, connecting, wallet, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  const balance = useBalance(publicKey);
  const { log } = useLog();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // A disconnect can also happen from outside this component (e.g. the
  // wallet extension itself) -- the menu offering "Disconnect Wallet"
  // again on a wallet that's already gone would be a confusing dead end.
  useEffect(() => {
    if (!connected) setOpen(false);
  }, [connected]);

  if (!connected || !publicKey) {
    return (
      <button
        type="button"
        className="wallet-control-connect"
        onClick={() => setVisible(true)}
        disabled={connecting}
      >
        <Icon name="wallet" size={16} />
        {connecting ? "Connecting..." : "Connect Wallet"}
      </button>
    );
  }

  const address = publicKey.toBase58();
  const networkLabel = CLUSTER_LABEL[CLUSTER] ?? CLUSTER;
  const balanceLabel = balance === null ? "..." : (balance / 1e9).toFixed(3);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      log(`error: couldn't copy address -- ${describeError(err)}`);
    }
  };

  const handleDisconnect = async () => {
    setOpen(false);
    try {
      await disconnect();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    }
  };

  return (
    <div className="wallet-control">
      <button
        type="button"
        className="wallet-control-trigger"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Wallet ${shorten(address)}, ${
          balance === null ? "balance loading" : `${balanceLabel} SOL`
        } -- open wallet menu`}
        title={`${address}\n${networkLabel}`}
      >
        {wallet?.adapter.icon ? (
          <img src={wallet.adapter.icon} alt="" className="wallet-control-icon" width={16} height={16} />
        ) : (
          <Icon name="wallet" size={16} />
        )}
        <span className="mono wallet-control-address">{shorten(address)}</span>
        <span className="wallet-control-divider" aria-hidden="true" />
        <Icon name="solana" size={13} className="wallet-control-sol-icon" />
        <span className="wallet-control-balance">{balanceLabel} SOL</span>
        <Icon name="chevron" size={13} className="wallet-control-chevron" />
      </button>

      {open && (
        <>
          <div className="wallet-control-backdrop" onClick={() => setOpen(false)} />
          <div className="wallet-control-panel" role="menu">
            <div className="wallet-control-panel-row">
              <span className="wallet-control-panel-label">Address</span>
              <span className="mono wallet-control-full-address">{address}</span>
            </div>
            <div className="wallet-control-panel-row">
              <span className="wallet-control-panel-label">Network</span>
              <span className="wallet-control-network">
                <Icon name="globe" size={13} /> {networkLabel}
              </span>
            </div>
            {/* Repeats the trigger's own balance -- the trigger hides its
                balance at narrow widths (see .wallet-control-balance's
                mobile rule in App.css) to keep the compact header from
                overflowing, so this is where that figure stays reachable
                on a phone. */}
            <div className="wallet-control-panel-row">
              <span className="wallet-control-panel-label">Balance</span>
              <span className="wallet-control-network">
                <Icon name="solana" size={13} /> {balanceLabel} SOL
              </span>
            </div>
            <div className="wallet-control-panel-actions">
              <button type="button" role="menuitem" onClick={handleCopy}>
                <Icon name="copy" size={15} /> {copied ? "Copied" : "Copy Address"}
              </button>
              <button type="button" role="menuitem" className="btn-danger-ghost" onClick={handleDisconnect}>
                <Icon name="logout" size={15} /> Disconnect Wallet
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
