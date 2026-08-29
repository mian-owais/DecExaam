import { useMemo } from "react";
import { Outlet } from "react-router-dom";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter, SolflareWalletAdapter } from "@solana/wallet-adapter-wallets";
import { RPC_ENDPOINT } from "./solana";
import "@solana/wallet-adapter-react-ui/styles.css";

/**
 * The Solana provider stack, as a route wrapper rather than a root-level
 * one (it used to live in main.tsx around the whole app).
 *
 * web3.js + Anchor + the wallet adapters and their stylesheet are by far
 * the heaviest thing this app ships. Mounting them at the root meant the
 * marketing landing page and the guide -- the two routes a cold visitor
 * actually arrives on, and the only two that touch no chain data at all
 * -- paid for the entire wallet stack before they could render a single
 * word of copy. Sitting on a route instead, the whole thing is one lazy
 * chunk that loads when someone first navigates to a page that genuinely
 * needs a connection.
 *
 * Everything below this wrapper may use useConnection/useWallet freely,
 * including the eagerly-imported Layout: React Router resolves this
 * element before rendering the child route, so the provider is always in
 * place by the time a descendant's hook runs.
 */
export default function SolanaProviders() {
  // Wallet-Standard-compatible extensions (most current Phantom/Solflare/
  // Backpack builds) self-register and are auto-detected with no entry
  // needed here. PhantomWalletAdapter/SolflareWalletAdapter are an explicit
  // fallback for the extension versions that predate Wallet Standard
  // support (or otherwise fail to register in time) -- without them, those
  // installs show up as "you'll need a wallet" with nothing listed, even
  // though the extension is present. wallet-adapter-react de-dupes an
  // explicit adapter against its Wallet Standard counterpart automatically,
  // so a wallet that supports both never appears twice.
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);

  return (
    <ConnectionProvider endpoint={RPC_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <Outlet />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
