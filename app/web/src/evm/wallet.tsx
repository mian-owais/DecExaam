/**
 * The connected wallet, for the whole app.
 *
 * Replaces `@solana/wallet-adapter-react`. There is one hook, `useWallet`,
 * and what it hands back is an ethers `Signer` plus the address it signs
 * as -- everything a page needs to call `examFor(signer)`.
 *
 * Two kinds of wallet can be connected:
 *
 *   - an injected EIP-1193 wallet (MetaMask, Core, ...). Connecting
 *     switches it to the app's chain, adding the chain first if the
 *     wallet has never seen it. The wallet's own account and network
 *     changes are followed, so the app never signs as an account the
 *     wallet is no longer showing.
 *
 *   - on a local Hardhat node only, a built-in "dev wallet": one of
 *     Hardhat's well-known development accounts, signing in the page. It
 *     makes the app usable locally with no browser extension at all. See
 *     `devWalletAllowed` in signers.ts for the guard; on any other
 *     network the option is not offered and `connect` refuses it.
 *
 * The last choice is remembered and restored on the next visit without a
 * prompt: an injected wallet only if it still reports an authorized
 * account on the right chain, a dev account always.
 *
 * Vite-only (reads the active network from config.ts). The hook and its
 * types live in walletContext.ts, which imports nothing heavy, so the
 * app's entry chunk can use `useWallet` without pulling in ethers; they
 * are re-exported here for everything inside the chain shell.
 */

import { BrowserProvider, type Eip1193Provider, type Signer, getAddress } from "ethers";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EVM_NETWORK } from "./config";
import { connectBrowserWallet } from "./contract";
import { DEV_ACCOUNT_COUNT, devAccountAddresses, devSigner, devWalletAllowed } from "./signers";
import { provider } from "../chain";
import { WalletContext, type WalletChoice, type WalletState } from "./walletContext";

export { useWallet, type WalletChoice, type WalletState } from "./walletContext";

const CHOICE_KEY = "decexam:wallet-choice";

function readChoice(): WalletChoice | null {
  try {
    const raw = localStorage.getItem(CHOICE_KEY);
    if (raw === "injected") return { kind: "injected" };
    const dev = raw?.match(/^dev:(\d)$/);
    if (dev && Number(dev[1]) < DEV_ACCOUNT_COUNT) return { kind: "dev", index: Number(dev[1]) };
  } catch {
    // Storage blocked: nothing to restore.
  }
  return null;
}

function writeChoice(choice: WalletChoice | null): void {
  try {
    if (!choice) localStorage.removeItem(CHOICE_KEY);
    else localStorage.setItem(CHOICE_KEY, choice.kind === "dev" ? `dev:${choice.index}` : "injected");
  } catch {
    // Storage blocked: the choice just won't survive a reload.
  }
}

/**
 * Wallets that announce themselves through EIP-6963. With several wallet
 * extensions installed, `window.ethereum` belongs to whichever one won the
 * race to inject it -- often a wallet for another chain (TronLink,
 * Phantom) that proxies or breaks requests. Announced wallets are named,
 * so MetaMask or Core can be picked on purpose.
 */
type Announced = { info: { rdns?: string; name?: string }; provider: NonNullable<Window["ethereum"]> };
const announced: Announced[] = [];
if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (event) => {
    const detail = (event as CustomEvent<Announced>).detail;
    if (detail?.provider && !announced.some((a) => a.provider === detail.provider)) announced.push(detail);
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

/** Wallets that speak Avalanche, in order of preference. */
const PREFERRED_RDNS = ["io.metamask", "app.core.extension", "app.core"];

function injectedWallet(): NonNullable<Window["ethereum"]> | null {
  if (typeof window === "undefined") return null;
  for (const rdns of PREFERRED_RDNS) {
    const match = announced.find((a) => a.info?.rdns === rdns);
    if (match) return match.provider;
  }
  return window.ethereum ?? announced[0]?.provider ?? null;
}

/** UTF-8 text as 0x-prefixed hex, the form `personal_sign` expects. */
function utf8Hex(text: string): string {
  return "0x" + Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("");
}

function messageOf(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  if (typeof short === "string" && short.trim()) return short.trim();
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 4001) return "The request was rejected in the wallet";
  if (code === -32002) return "The wallet already has a request waiting: open the wallet extension and answer it";
  // Wallets reject with plain objects ({ code, message }), not Error instances.
  const message = (err as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message.trim()) return message.trim();
  return err instanceof Error ? String(err) : `Wallet error: ${JSON.stringify(err)}`;
}

type Connected = { address: string; signer: Signer; choice: WalletChoice };

async function adoptInjected(injected: Eip1193Provider): Promise<Connected> {
  const signer = await new BrowserProvider(injected, EVM_NETWORK.chainId).getSigner();
  return { address: getAddress(await signer.getAddress()), signer, choice: { kind: "injected" } };
}

async function adoptDev(index: number): Promise<Connected> {
  // Throws on anything but a local Hardhat node.
  const signer = devSigner(EVM_NETWORK, provider, index);
  return { address: getAddress(await signer.getAddress()), signer, choice: { kind: "dev", index } };
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<Connected | null>(null);
  // Starts true when there is a choice to restore, so a gate that renders
  // "connect your wallet" does not flash before the restore has run.
  const [connecting, setConnecting] = useState(() => readChoice() !== null);
  const [error, setError] = useState<string | null>(null);
  // Invalidates a connection attempt that a later one (or a disconnect)
  // has overtaken, so a slow wallet prompt cannot overwrite a newer choice.
  const attempt = useRef(0);

  const devAccounts = useMemo(() => devAccountAddresses(EVM_NETWORK), []);
  const hasInjectedWallet = injectedWallet() !== null;

  const connect = useCallback(async (choice?: WalletChoice): Promise<void> => {
    const id = ++attempt.current;
    setConnecting(true);
    setError(null);
    try {
      const injected = injectedWallet();
      const resolved: WalletChoice =
        choice ?? (injected || !devWalletAllowed(EVM_NETWORK) ? { kind: "injected" } : { kind: "dev", index: 0 });

      let next: Connected;
      if (resolved.kind === "dev") {
        next = await adoptDev(resolved.index);
      } else {
        if (!injected) {
          throw new Error("No browser wallet found. Install Core or MetaMask, then reload this page.");
        }
        await connectBrowserWallet(EVM_NETWORK, injected);
        next = await adoptInjected(injected);
      }
      if (id !== attempt.current) return;
      setCurrent(next);
      writeChoice(next.choice);
    } catch (err) {
      if (id === attempt.current) setError(messageOf(err));
      throw err;
    } finally {
      if (id === attempt.current) setConnecting(false);
    }
  }, []);

  const disconnect = useCallback(async (): Promise<void> => {
    attempt.current++;
    setCurrent(null);
    setConnecting(false);
    setError(null);
    writeChoice(null);
  }, []);

  // Restore the last choice once, without prompting.
  useEffect(() => {
    const choice = readChoice();
    if (!choice) return;
    const id = ++attempt.current;
    (async () => {
      let next: Connected | null = null;
      if (choice.kind === "dev") {
        if (devWalletAllowed(EVM_NETWORK)) next = await adoptDev(choice.index);
      } else {
        const injected = injectedWallet();
        if (injected) {
          // `eth_accounts` and `eth_chainId` never prompt. Anything that
          // would need a prompt (locked wallet, wrong network) is left for
          // the user to start by pressing Connect.
          const accounts = (await injected.request({ method: "eth_accounts" })) as string[];
          const chainId = (await injected.request({ method: "eth_chainId" })) as string;
          if (accounts.length > 0 && Number(BigInt(chainId)) === EVM_NETWORK.chainId) {
            next = await adoptInjected(injected);
          }
        }
      }
      if (id !== attempt.current) return;
      if (next) setCurrent(next);
      else writeChoice(null);
    })()
      .catch(() => {
        // A wallet that cannot be restored silently is simply not connected.
      })
      .finally(() => {
        if (id === attempt.current) setConnecting(false);
      });
  }, []);

  // Follow the injected wallet's own account and network changes.
  const isInjected = current?.choice.kind === "injected";
  useEffect(() => {
    const injected = injectedWallet();
    if (!isInjected || !injected?.on) return;

    const drop = (reason: string | null) => {
      attempt.current++;
      setCurrent(null);
      setError(reason);
    };
    const readopt = () => {
      const id = ++attempt.current;
      adoptInjected(injected)
        .then((next) => {
          if (id === attempt.current) setCurrent(next);
        })
        .catch((err) => {
          if (id === attempt.current) drop(messageOf(err));
        });
    };
    const onAccounts = (accounts: string[]) => {
      if (accounts.length === 0) {
        writeChoice(null);
        drop(null);
      } else {
        readopt();
      }
    };
    const onChain = (chainId: string) => {
      if (Number(BigInt(chainId)) === EVM_NETWORK.chainId) readopt();
      else drop(`The wallet switched to another network. Connect again to return to ${EVM_NETWORK.label}.`);
    };

    injected.on("accountsChanged", onAccounts as never);
    injected.on("chainChanged", onChain as never);
    return () => {
      injected.removeListener?.("accountsChanged", onAccounts as never);
      injected.removeListener?.("chainChanged", onChain as never);
    };
  }, [isInjected]);

  const signer = current?.signer ?? null;
  const signMessage = useCallback(
    async (text: string): Promise<string> => {
      if (!signer || !current) throw new Error("connect a wallet first");
      const injected = current.choice.kind === "injected" ? injectedWallet() : null;
      if (!injected) return signer.signMessage(text);
      // Straight to the wallet rather than through ethers, whose wrapper
      // turns some wallets' rejections into "could not coalesce error" and
      // hides the wallet's own reason.
      const sign = () =>
        injected.request({ method: "personal_sign", params: [utf8Hex(text), current.address.toLowerCase()] });
      try {
        let signature: unknown;
        try {
          signature = await sign();
        } catch (err) {
          // 4100: this wallet has not authorized the account for this site
          // (say, the connection was made through another extension that
          // had claimed window.ethereum, or MetaMask granted the site
          // accounts on other networks than this one). eth_requestAccounts
          // returns silently when some permission exists, so ask for the
          // permission itself, which always shows the wallet's prompt.
          if ((err as { code?: unknown } | null)?.code !== 4100) throw err;
          await injected.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
          signature = await sign();
        }
        if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
          throw new Error(`the wallet returned an unexpected signature: ${JSON.stringify(signature)}`);
        }
        return signature;
      } catch (err) {
        throw new Error(messageOf(err));
      }
    },
    [signer, current]
  );

  const value = useMemo<WalletState>(
    () => ({
      address: current?.address ?? null,
      signer,
      connected: current !== null,
      connecting,
      kind: current?.choice.kind ?? null,
      devIndex: current?.choice.kind === "dev" ? current.choice.index : null,
      error,
      hasInjectedWallet,
      devAccounts,
      connect,
      disconnect,
      signMessage,
    }),
    [current, signer, connecting, error, hasInjectedWallet, devAccounts, connect, disconnect, signMessage]
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
