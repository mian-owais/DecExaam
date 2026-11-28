import { Outlet } from "react-router-dom";
import { WalletProvider } from "./evm/wallet";

/**
 * Route wrapper, not an app-root wrapper: only the routes nested under it
 * get a wallet, so the routes that never touch the chain (landing, guide,
 * pricing, auth, blog) don't download ethers and the contract bindings.
 *
 * There is no connection provider alongside it, as there was on Solana.
 * Reads go through the one provider chain.ts exports, which any module
 * can import directly; only the wallet is React state.
 */
export default function ChainProviders() {
  return (
    <WalletProvider>
      <Outlet />
    </WalletProvider>
  );
}
