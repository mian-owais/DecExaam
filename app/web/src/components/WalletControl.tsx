import { useEffect, useState } from "react";
import Icon from "./Icon";
import WalletConnectButton, { WalletChoices } from "./WalletConnectButton";
import { useBalance } from "../hooks";
import { useLog } from "../log";
import { EVM_NETWORK, NATIVE_SYMBOL, describeError, formatAvax, shortenHex } from "../chain";
import { useWallet } from "../evm/wallet";

/**
 * The topbar's wallet control. Disconnected, it is WalletConnectButton
 * (the same control every "connect your wallet" gate renders, so the
 * choice of wallet is made in one place). Once connected it renders its
 * own trigger + dropdown, so identity, balance, network and actions read
 * as one unit.
 *
 * On a local Hardhat node the dropdown also lists the dev accounts, so a
 * developer can switch between "the teacher" and "a co-signer" without
 * leaving the page. That section does not exist on any other network:
 * `devAccounts` is empty there.
 */
export default function WalletControl() {
  const { address, connected, kind, devIndex, devAccounts, disconnect } = useWallet();
  const balance = useBalance(address);
  const { log } = useLog();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Close on Escape, same convention as the app's other overlays (Modal.tsx).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // A wallet that disconnects out from under an open panel (e.g. the
  // extension locked itself) shouldn't leave a stale dropdown behind.
  useEffect(() => {
    if (!connected) setOpen(false);
  }, [connected]);

  if (!connected || !address) return <WalletConnectButton align="end" />;

  const networkLabel = EVM_NETWORK.label;
  const balanceLabel = balance === null ? "..." : formatAvax(balance, 3);
  const walletLabel = kind === "dev" ? `Dev account #${devIndex}` : "Browser wallet";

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
        aria-label={`Wallet ${shortenHex(address)}, ${
          balance === null ? "balance loading" : `${balanceLabel} ${NATIVE_SYMBOL}`
        } -- open wallet menu`}
        title={`${address}\n${networkLabel}`}
      >
        <Icon name={kind === "dev" ? "zap" : "wallet"} size={16} />
        <span className="mono wallet-control-address">{shortenHex(address)}</span>
        <span className="wallet-control-divider" aria-hidden="true" />
        <span className="wallet-control-balance">
          {balanceLabel} {NATIVE_SYMBOL}
        </span>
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
              <span className="wallet-control-panel-label">Wallet</span>
              <span className="wallet-control-network">
                <Icon name={kind === "dev" ? "zap" : "wallet"} size={13} /> {walletLabel}
              </span>
            </div>
            <div className="wallet-control-panel-row">
              <span className="wallet-control-panel-label">Network</span>
              <span className="wallet-control-network">
                <Icon name="globe" size={13} /> {networkLabel}
              </span>
            </div>
            {/* Repeated here, not just in the trigger above: the trigger
                hides its balance below 640px to save room (see App.css),
                so this is the only place it's reachable on a phone. */}
            <div className="wallet-control-panel-row">
              <span className="wallet-control-panel-label">Balance</span>
              <span className="wallet-control-network">
                {balanceLabel} {NATIVE_SYMBOL}
              </span>
            </div>
            {devAccounts.length > 0 && (
              <>
                <span className="wallet-control-panel-label">Switch account (local node only)</span>
                <WalletChoices onPicked={() => setOpen(false)} />
              </>
            )}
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
