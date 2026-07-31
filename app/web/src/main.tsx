import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import App from "./App";
import { LogProvider } from "./log";
import { RPC_ENDPOINT } from "./solana";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./App.css";

// Passing wallets={[]} is intentional: modern wallet extensions (Phantom,
// Solflare, Backpack, ...) self-register via the Wallet Standard, and
// wallet-adapter-react auto-detects them without needing an explicit list.
function Root() {
  const wallets = useMemo(() => [], []);
  return (
    <BrowserRouter>
      <ConnectionProvider endpoint={RPC_ENDPOINT}>
        <WalletProvider wallets={wallets} autoConnect>
          <WalletModalProvider>
            <LogProvider>
              <App />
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
