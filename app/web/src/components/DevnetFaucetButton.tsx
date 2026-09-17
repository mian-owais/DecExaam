import { useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import Icon from "./Icon";
import { useLog } from "../log";
import { airdrop, describeError } from "../solana";
import { IS_LOCALNET, SUPPORTS_AIRDROP } from "../rpcConfig";

/**
 * The devnet/localnet SOL faucet action, split out of the old WalletCard.tsx
 * (now retired) as its own compact secondary control -- distinct from
 * WalletControl, since it's an action, not part of the wallet's own
 * identity. Same three-way cluster branch as before: a local validator's
 * faucet always succeeds so this calls it directly; the shared public
 * devnet faucet rate-limits fast, so that degrades to a link out to its
 * own site instead of surfacing a raw 429; mainnet has no faucet at all.
 */
export default function DevnetFaucetButton() {
  const { publicKey, connected } = useWallet();
  const { log } = useLog();
  const [busy, setBusy] = useState(false);

  if (!connected || !publicKey || !SUPPORTS_AIRDROP) return null;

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

  if (IS_LOCALNET) {
    return (
      <button
        type="button"
        className="devnet-faucet-btn"
        disabled={busy}
        onClick={handleAirdrop}
        title="Airdrop 5 SOL from the local validator"
        aria-label={busy ? "Airdropping 5 SOL" : "Get Devnet SOL"}
      >
        <Icon name="droplet" size={14} />
        <span className="devnet-faucet-btn-label">{busy ? "Airdropping..." : "Get Devnet SOL"}</span>
      </button>
    );
  }

  return (
    <a
      href="https://faucet.solana.com"
      target="_blank"
      rel="noreferrer"
      className="devnet-faucet-btn"
      title="Opens Solana's devnet faucet in a new tab -- available on Devnet only"
      aria-label="Get Devnet SOL (opens Solana's faucet in a new tab)"
    >
      <Icon name="droplet" size={14} />
      <span className="devnet-faucet-btn-label">Get Devnet SOL</span>
    </a>
  );
}
