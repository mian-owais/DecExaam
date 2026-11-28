/**
 * Typed handles on the DecExam contract.
 *
 * `DecExam` is the TypeChain binding generated from the Solidity source,
 * so every call, return value and event is checked by the compiler. A
 * contract change that breaks a caller fails `tsc`, not a student.
 *
 * Node-safe: the network is always an argument. Browser code passes
 * `EVM_NETWORK` from config.ts.
 */

import { BrowserProvider, JsonRpcProvider, type ContractRunner, type Eip1193Provider, type Signer } from "ethers";
import { DecExam__factory, type DecExam } from "./generated/typechain";
import { requireDeployment, walletChainParams, type EvmNetwork } from "./network";

export type { DecExam };

/** A read-only provider for `network`. `staticNetwork` skips a chain-id probe on every call. */
export function readProvider(network: EvmNetwork): JsonRpcProvider {
  return new JsonRpcProvider(network.rpcUrl, network.chainId, { staticNetwork: true });
}

/** The contract on `network`, bound to a provider (reads) or a signer (writes). */
export function decExam(network: EvmNetwork, runner: ContractRunner): DecExam {
  return DecExam__factory.connect(requireDeployment(network).address, runner);
}

/** Reads only: no wallet needed. What the results and certificate pages use. */
export function decExamReader(network: EvmNetwork): DecExam {
  return decExam(network, readProvider(network));
}

/**
 * Connects the user's browser wallet (MetaMask, Core, ...) and makes sure
 * it is on the app's chain, adding the chain to the wallet first if it
 * has never seen it. Returns a signer ready for `decExam(network, signer)`.
 */
export async function connectBrowserWallet(network: EvmNetwork, injected: Eip1193Provider): Promise<Signer> {
  const params = walletChainParams(network);
  await injected.request({ method: "eth_requestAccounts" });
  try {
    await injected.request({ method: "wallet_switchEthereumChain", params: [{ chainId: params.chainId }] });
  } catch (err) {
    // The user saying no is final. Anything else most likely means the
    // wallet does not know this chain yet: 4902, which MetaMask sometimes
    // reports nested (-32603 with data.originalError.code 4902), and other
    // wallets report under their own codes. Adding the chain also switches
    // to it, and fails with a clear message if that was not the problem.
    if (errorCode(err) === 4001) throw err;
    await injected.request({ method: "wallet_addEthereumChain", params: [params] });
  }
  return new BrowserProvider(injected, network.chainId).getSigner();
}

/** An EIP-1193 error code, looking inside the wrappers some wallets add. */
function errorCode(err: unknown): number | undefined {
  const e = err as { code?: unknown; data?: { originalError?: { code?: unknown } } } | null;
  const nested = e?.data?.originalError?.code;
  if (typeof nested === "number") return nested;
  return typeof e?.code === "number" ? e.code : undefined;
}

/** Mirrors `TestStatus` in the contract. */
export const TestStatus = { Created: 0, Unlocked: 1, Ended: 2, Completed: 3 } as const;
export type TestStatusName = keyof typeof TestStatus;

export function statusName(status: bigint | number): TestStatusName {
  const entry = Object.entries(TestStatus).find(([, v]) => v === Number(status));
  if (!entry) throw new Error(`unknown test status ${status}`);
  return entry[0] as TestStatusName;
}

/** Which signers have set their bit in an approval bitmap. Bit i is `signers[i]`. */
export function approversIn(signers: readonly string[], bitmap: bigint | number): string[] {
  const bits = Number(bitmap);
  return signers.filter((_, i) => (bits & (1 << i)) !== 0);
}

/**
 * Encodes calls for `multicall`, which runs them atomically as the
 * caller. The EVM form of a Solana transaction carrying several
 * instructions:
 *
 *   await exam.multicall(bundle(exam, [
 *     ["endTest", [sessionId]],
 *     ["approveReveal", [sessionId]],
 *     ["revealAnswerKey", [sessionId, 0, key, salt]],
 *   ]));
 *
 * `multicall` is not payable, so funding students goes through
 * `registerStudents` instead.
 */
export function bundle(exam: DecExam, calls: [name: string, args: unknown[]][]): string[] {
  return calls.map(([name, args]) => exam.interface.encodeFunctionData(name as never, args as never));
}
