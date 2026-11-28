import { useEffect, useState } from "react";
import Icon from "./Icon";
import { useWallet, type WalletChoice } from "../evm/walletContext";
import { shortenHex } from "../avax";

/**
 * The list of wallets that can be connected, as menu buttons: the
 * browser's injected wallet, and -- on a local Hardhat node only -- the
 * built-in dev accounts. Shared by WalletConnectButton's chooser and
 * WalletControl's "switch account" section.
 *
 * `devAccounts` is empty on every network but a local node, so nothing
 * here needs to know which network it is on to stay honest.
 */
export function WalletChoices({ onPicked }: { onPicked?: () => void }) {
  const { connect, hasInjectedWallet, devAccounts, kind, devIndex, connecting } = useWallet();

  const pick = (choice: WalletChoice) => {
    onPicked?.();
    // The provider records the failure in `error`; nothing more to do here.
    connect(choice).catch(() => {});
  };

  return (
    <div className="wallet-control-panel-actions">
      {hasInjectedWallet ? (
        <button type="button" role="menuitem" disabled={connecting} onClick={() => pick({ kind: "injected" })}>
          <Icon name="wallet" size={15} /> Browser wallet{kind === "injected" ? " (connected)" : ""}
        </button>
      ) : (
        devAccounts.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            No browser wallet found. Install{" "}
            <a href="https://core.app" target="_blank" rel="noreferrer">
              Core
            </a>{" "}
            or{" "}
            <a href="https://metamask.io" target="_blank" rel="noreferrer">
              MetaMask
            </a>
            , then reload this page.
          </p>
        )
      )}
      {devAccounts.map((address, index) => (
        <button
          key={address}
          type="button"
          role="menuitem"
          disabled={connecting}
          onClick={() => pick({ kind: "dev", index })}
          title={`${address}\nHardhat development account #${index} -- local node only`}
        >
          <Icon name="zap" size={15} /> Dev account #{index}
          <span className="mono" style={{ marginLeft: "auto", fontWeight: 400 }}>
            {shortenHex(address)}
          </span>
          {kind === "dev" && devIndex === index ? <Icon name="check" size={13} /> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * The connect-wallet button: what `WalletMultiButton` was.
 *
 * Disconnected, it connects -- directly when there is exactly one way to
 * (a browser wallet on a public network), through a short chooser when
 * there are several (a local node, where the dev accounts are offered
 * too) or none (where it says what to install). Connected, it shows the
 * short address and opens a menu to switch account or disconnect.
 *
 * WalletControl is the richer topbar control (balance, network, copy);
 * this is the compact one for gates and empty states. They share the
 * same classes so they cannot drift apart.
 *
 * `align` says which edge of the button the menu hangs from: "start"
 * (the default) for a button at the left of a card, "end" for one at the
 * right of the topbar, where a left-hung menu would leave the viewport.
 */
export default function WalletConnectButton({ align = "start" }: { align?: "start" | "end" }) {
  const { address, connected, connecting, connect, disconnect, hasInjectedWallet, devAccounts, error } = useWallet();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const onlyInjected = hasInjectedWallet && devAccounts.length === 0;

  const handleClick = () => {
    if (!connected && onlyInjected) {
      connect().catch(() => {});
      return;
    }
    setOpen((o) => !o);
  };

  return (
    <div className={align === "start" ? "wallet-control wallet-control-start" : "wallet-control"}>
      <button
        type="button"
        className={connected ? "wallet-control-trigger" : "wallet-control-connect"}
        onClick={handleClick}
        disabled={connecting}
        aria-haspopup={connected || !onlyInjected ? "true" : undefined}
        aria-expanded={connected || !onlyInjected ? open : undefined}
        title={address ?? undefined}
      >
        <Icon name="wallet" size={16} />
        {connecting ? (
          "Connecting..."
        ) : connected && address ? (
          <span className="mono wallet-control-address">{shortenHex(address)}</span>
        ) : (
          "Connect Wallet"
        )}
        {connected && <Icon name="chevron" size={13} className="wallet-control-chevron" />}
      </button>
      {!connected && !open && error && (
        <p className="hint error" role="alert" style={{ margin: "6px 0 0" }}>
          {error}
        </p>
      )}
      {open && (
        <>
          <div className="wallet-control-backdrop" onClick={() => setOpen(false)} />
          <div className="wallet-control-panel" role="menu">
            {connected && address && (
              <div className="wallet-control-panel-row">
                <span className="wallet-control-panel-label">Address</span>
                <span className="mono wallet-control-full-address">{address}</span>
              </div>
            )}
            {(!connected || devAccounts.length > 0) && <WalletChoices onPicked={() => setOpen(false)} />}
            {connected && (
              <div className="wallet-control-panel-actions">
                <button
                  type="button"
                  role="menuitem"
                  className="btn-danger-ghost"
                  onClick={() => {
                    setOpen(false);
                    void disconnect();
                  }}
                >
                  <Icon name="logout" size={15} /> Disconnect Wallet
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
