/**
 * The wallet context and its hook, apart from the provider that fills it.
 *
 * Kept free of runtime imports beyond React (the ethers import is
 * type-only) so that App.tsx, which is in the entry chunk, can call
 * `useWallet` in its route guards without dragging ethers and the
 * contract bindings into the first download. The provider itself is in
 * wallet.tsx and arrives with the chain shell.
 */

import { createContext, useContext } from "react";
import type { Signer } from "ethers";

export type WalletChoice = { kind: "injected" } | { kind: "dev"; index: number };

export type WalletState = {
  /** Checksummed address of the connected account, or null. */
  address: string | null;
  /** Signs and sends as `address`. Pass to `examFor`. Null when disconnected. */
  signer: Signer | null;
  connected: boolean;
  /** True while a connection is being established, including the silent restore on page load. */
  connecting: boolean;
  /** Which kind of wallet is connected. */
  kind: WalletChoice["kind"] | null;
  /** The dev account in use, when `kind` is "dev". */
  devIndex: number | null;
  /** Why the last connection attempt failed, or why the wallet was dropped. Cleared by the next attempt. */
  error: string | null;
  /** Whether the browser has an injected wallet to connect. */
  hasInjectedWallet: boolean;
  /** Addresses of the dev accounts. Empty everywhere except a local Hardhat node. */
  devAccounts: string[];
  /**
   * Connects a wallet. With no argument it connects the injected wallet,
   * or dev account 0 where there is no injected wallet and the dev wallet
   * is available. Rejects (and sets `error`) if the user refuses.
   */
  connect(choice?: WalletChoice): Promise<void>;
  disconnect(): Promise<void>;
  /** EIP-191 `personal_sign` of a UTF-8 message; resolves to the 65-byte signature as `0x` hex. */
  signMessage(text: string): Promise<string>;
};

export const WalletContext = createContext<WalletState | null>(null);

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used within a WalletProvider (see ChainProviders.tsx)");
  return ctx;
}
