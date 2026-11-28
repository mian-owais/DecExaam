import { useState } from "react";
import Icon from "./Icon";
import { useLog } from "../log";
import { IS_LOCALHOST, NATIVE_SYMBOL, PUBLIC_FAUCET_URL, describeError, localFaucet } from "../chain";
import { useWallet } from "../evm/wallet";
import { notifyBalanceChanged } from "../hooks";

/** What one press of the local faucet adds, in whole AVAX. */
const LOCAL_FAUCET_AVAX = 100;

/**
 * The test-funds action, as its own compact secondary control -- distinct
 * from WalletControl, since it's an action, not part of the wallet's own
 * identity. Two cases, by network:
 *
 *   - a local Hardhat node: a button that credits the connected address
 *     directly (`hardhat_setBalance`). It cannot fail for lack of funds
 *     and never leaves the machine.
 *   - Fuji: a link out to Avalanche's own testnet faucet. The app has no
 *     faucet of its own there and does not pretend to.
 *
 * Renders nothing when no wallet is connected, or on a network with
 * neither (there is none configured today; a mainnet build would be one).
 *
 * The file keeps its name from the Solana build so the layout that
 * imports it does not change.
 */
export default function DevnetFaucetButton() {
  const { address, connected } = useWallet();
  const { log } = useLog();
  const [busy, setBusy] = useState(false);

  if (!connected || !address) return null;

  if (IS_LOCALHOST) {
    const handleFaucet = async () => {
      setBusy(true);
      try {
        await localFaucet(address);
        notifyBalanceChanged();
        log(`added ${LOCAL_FAUCET_AVAX} test ${NATIVE_SYMBOL} to the connected wallet`);
      } catch (err) {
        log(`error: ${describeError(err)}`);
      } finally {
        setBusy(false);
      }
    };
    return (
      <button
        type="button"
        className="devnet-faucet-btn"
        disabled={busy}
        onClick={handleFaucet}
        title={`Add ${LOCAL_FAUCET_AVAX} test ${NATIVE_SYMBOL} from the local Hardhat node`}
        aria-label={busy ? `Adding test ${NATIVE_SYMBOL}` : `Get test ${NATIVE_SYMBOL}`}
      >
        <Icon name="droplet" size={14} />
        <span className="devnet-faucet-btn-label">{busy ? "Adding..." : `Get test ${NATIVE_SYMBOL}`}</span>
      </button>
    );
  }

  if (!PUBLIC_FAUCET_URL) return null;

  return (
    <a
      href={PUBLIC_FAUCET_URL}
      target="_blank"
      rel="noreferrer"
      className="devnet-faucet-btn"
      title="Opens Avalanche's Fuji testnet faucet in a new tab"
      aria-label={`Get test ${NATIVE_SYMBOL} (opens Avalanche's testnet faucet in a new tab)`}
    >
      <Icon name="droplet" size={14} />
      <span className="devnet-faucet-btn-label">Get test {NATIVE_SYMBOL}</span>
    </a>
  );
}
