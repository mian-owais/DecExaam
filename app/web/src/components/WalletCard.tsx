import { useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useBalance } from "../hooks";
import { useLog } from "../log";
import { airdrop, describeError } from "../solana";

function shorten(base58: string): string {
  return `${base58.slice(0, 4)}...${base58.slice(-4)}`;
}

/** Compact wallet status + airdrop, docked in the sidebar so it isn't repeated on every page. */
export default function WalletCard() {
  const { publicKey, connected } = useWallet();
  const balance = useBalance(publicKey);
  const { log } = useLog();
  const [busy, setBusy] = useState(false);

  if (!connected || !publicKey) return null;

  const handleAirdrop = async () => {
    setBusy(true);
    try {
      await airdrop(publicKey);
      log("airdropped 5 SOL");
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sidebar-wallet">
      <div className="sidebar-wallet-row">
        <span className="mono" title={publicKey.toBase58()}>
          {shorten(publicKey.toBase58())}
        </span>
        <span className="sidebar-wallet-balance">{balance === null ? "..." : (balance / 1e9).toFixed(3)} SOL</span>
      </div>
      <button type="button" disabled={busy} onClick={handleAirdrop}>
        Airdrop 5 SOL
      </button>
    </div>
  );
}
