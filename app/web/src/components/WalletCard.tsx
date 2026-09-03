import { useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useBalance } from "../hooks";
import { useLog } from "../log";
import { airdrop, describeError } from "../solana";
import { IS_LOCALNET, SUPPORTS_AIRDROP } from "../rpcConfig";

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
      {/* Direct airdrop only works against a local validator's own
          always-succeeds faucet. Pointed at devnet this hits the shared
          public faucet, which rate-limits fast and was surfacing a raw
          429 to creators with no real recourse -- that faucet's own site
          handles the fallback better, so that is what a devnet build
          links to. Mainnet has no faucet at all, so it gets neither.

          Keyed off the cluster, not `import.meta.env.DEV`: those agreed
          only while an unconfigured build meant surfpool, and a dev
          server pointed at devnet would otherwise show the button that
          cannot work. */}
      {IS_LOCALNET ? (
        <button type="button" disabled={busy} onClick={handleAirdrop}>
          Airdrop 5 SOL
        </button>
      ) : SUPPORTS_AIRDROP ? (
        <a href="https://faucet.solana.com" target="_blank" rel="noreferrer">
          Get devnet SOL
        </a>
      ) : null}
    </div>
  );
}
