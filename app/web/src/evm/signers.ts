/**
 * Signers that hold their key in the page instead of in a browser
 * extension: a student's derived wallet, and the local-development
 * accounts.
 *
 * Node-safe (the network and provider are arguments), so the guard that
 * keeps the dev accounts off a real network is covered by a test.
 */

import {
  HDNodeWallet,
  NonceManager,
  type Provider,
  type Signer,
  type TransactionRequest,
  type TransactionResponse,
} from "ethers";
import type { EvmNetwork } from "./network";

/**
 * A `NonceManager` that forgets its count when a send fails.
 *
 * ethers' own manager hands out the next nonce *before* it populates and
 * broadcasts the transaction, and does not hand it back if that fails. A
 * single refused transaction (a gas estimate that reverts, a dropped
 * connection) therefore leaves a gap: every later transaction from the
 * same signer is signed with a nonce one too high and sits in the pool
 * forever. For a student mid-exam that is every remaining answer.
 *
 * Resetting makes the next send read the nonce from the chain again,
 * which is always right once the failed transaction is known not to have
 * been broadcast.
 */
export class ResettingNonceManager extends NonceManager {
  override async sendTransaction(tx: TransactionRequest): Promise<TransactionResponse> {
    try {
      return await super.sendTransaction(tx);
    } catch (err) {
      this.reset();
      throw err;
    }
  }

  override connect(provider: null | Provider): ResettingNonceManager {
    return new ResettingNonceManager(this.signer.connect(provider));
  }
}

/** A key held in the page, ready to send back-to-back transactions through `provider`. */
export function managedSigner(wallet: Signer, provider: Provider): ResettingNonceManager {
  return new ResettingNonceManager(wallet.connect(provider));
}

/**
 * Hardhat's development mnemonic. It is printed by `npx hardhat node` and
 * in Hardhat's documentation; the accounts it derives hold funds on a
 * local node and nowhere else. Not a secret, and never to be treated as
 * one.
 */
const HARDHAT_DEV_MNEMONIC = "test test test test test test test test test test test junk";

/** How many of Hardhat's twenty accounts the app offers. */
export const DEV_ACCOUNT_COUNT = 5;

/**
 * Whether the built-in dev wallet may exist on `network`: only a local
 * Hardhat node, identified by both its name and its chain id. Everything
 * that touches the dev accounts goes through this, so no configuration of
 * a Fuji or mainnet build can reach them.
 */
export function devWalletAllowed(network: Pick<EvmNetwork, "name" | "chainId">): boolean {
  return network.name === "localhost" && network.chainId === 31337;
}

function devAccount(index: number): HDNodeWallet {
  if (!Number.isInteger(index) || index < 0 || index >= DEV_ACCOUNT_COUNT) {
    throw new Error(`dev account index must be 0 to ${DEV_ACCOUNT_COUNT - 1}`);
  }
  return HDNodeWallet.fromPhrase(HARDHAT_DEV_MNEMONIC, undefined, `m/44'/60'/0'/0/${index}`);
}

/** The addresses of the dev accounts, for the account picker. Empty on any network but a local node. */
export function devAccountAddresses(network: Pick<EvmNetwork, "name" | "chainId">): string[] {
  if (!devWalletAllowed(network)) return [];
  return Array.from({ length: DEV_ACCOUNT_COUNT }, (_, i) => devAccount(i).address);
}

/**
 * Dev account `index` as a signer on a local node. Throws on any other
 * network. (Were the check somehow bypassed, a transaction signed for
 * chain 31337 is still invalid everywhere else: the chain id is part of
 * what is signed.)
 */
export function devSigner(
  network: Pick<EvmNetwork, "name" | "chainId" | "label">,
  provider: Provider,
  index: number
): ResettingNonceManager {
  if (!devWalletAllowed(network)) {
    throw new Error(`the dev wallet exists only on a local Hardhat node, not on ${network.label}`);
  }
  return managedSigner(devAccount(index), provider);
}
