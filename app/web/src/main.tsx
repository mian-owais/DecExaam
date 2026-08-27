import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter, SolflareWalletAdapter } from "@solana/wallet-adapter-wallets";
import App from "./App";
import { LogProvider } from "./log";
import { RoleProvider } from "./role";
import { StudentAuthProvider } from "./studentAuth";
import ToastStack from "./components/ToastStack";
import { RPC_ENDPOINT } from "./solana";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./App.css";

// Wallet-Standard-compatible extensions (most current Phantom/Solflare/
// Backpack builds) self-register and are auto-detected with no entry
// needed here. PhantomWalletAdapter/SolflareWalletAdapter are an explicit
// fallback for the extension versions that predate Wallet Standard
// support (or otherwise fail to register in time) -- without them, those
// installs show up as "you'll need a wallet" with nothing listed, even
// though the extension is present. wallet-adapter-react de-dupes an
// explicit adapter against its Wallet Standard counterpart automatically,
// so a wallet that supports both never appears twice.
function Root() {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return (
    <BrowserRouter>
      <ConnectionProvider endpoint={RPC_ENDPOINT}>
        <WalletProvider wallets={wallets} autoConnect>
          <WalletModalProvider>
            <LogProvider>
              <RoleProvider>
                <StudentAuthProvider>
                  <App />
                </StudentAuthProvider>
              </RoleProvider>
              <ToastStack />
            </LogProvider>
          </WalletModalProvider>
        </WalletProvider>
      </ConnectionProvider>
    </BrowserRouter>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
