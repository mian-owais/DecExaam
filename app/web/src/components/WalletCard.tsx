import { useWallet } from "@solana/wallet-adapter-react";
import { useBalance } from "../hooks";
import { useLog } from "../log";
import { airdrop, describeError } from "../solana";
import { useState } from "react";

export default function WalletCard() {
  const { publicKey, connected } = useWallet();
  const balance = useBalance(publicKey);
  const { log } = useLog();
  const [busy, setBusy] = useState(false);

  const handleAirdrop = async () => {
    if (!publicKey) return;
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
    <section className="card">
      <h2>Your wallet</h2>
      {connected && publicKey ? (
        <div className="row wrap">
          <span className="mono">{publicKey.toBase58()}</span>
          <span>{balance === null ? "..." : (balance / 1e9).toFixed(3)} SOL</span>
          <button disabled={busy} onClick={handleAirdrop}>
            Airdrop 5 SOL
          </button>
        </div>
      ) : (
        <p>Connect a Solana wallet (Phantom, Solflare, ...) to act on-chain. Anyone can watch a session without one.</p>
      )}
    </section>
  );
}
