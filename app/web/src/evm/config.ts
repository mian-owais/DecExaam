/**
 * Which chain this build of the app talks to.
 *
 * One variable decides it:
 *
 *   VITE_EVM_NETWORK=localhost   a local Hardhat node (the default)
 *   VITE_EVM_NETWORK=fuji        Avalanche Fuji, chain id 43113
 *
 * The contract address is not configuration: it comes from
 * `generated/deployments.json`, which the deploy script writes. Switching
 * networks is therefore that one variable and nothing else.
 *
 * Vite-only (reads `import.meta.env`). Anything that must also run under
 * Node imports `network.ts` instead and takes the network as an argument.
 */

import { NETWORKS, isEvmNetworkName, requireDeployment, type EvmNetwork } from "./network";

const requested = (import.meta.env.VITE_EVM_NETWORK ?? "localhost").trim().toLowerCase();
if (!isEvmNetworkName(requested)) {
  throw new Error(`VITE_EVM_NETWORK must be "localhost" or "fuji", got "${requested}"`);
}

const rpcOverride = import.meta.env.VITE_EVM_RPC_URL?.trim();

/** The active network, with the RPC URL override applied if one is set. */
export const EVM_NETWORK: EvmNetwork = rpcOverride
  ? { ...NETWORKS[requested], rpcUrl: rpcOverride }
  : NETWORKS[requested];

const deployment = requireDeployment(EVM_NETWORK);

export const DEC_EXAM_ADDRESS = deployment.address;
/** Floor for every event query: nothing was emitted before the contract existed. */
export const DEC_EXAM_DEPLOY_BLOCK = deployment.deployBlock;
export const MAX_STUDENT_FUND_WEI = BigInt(deployment.maxStudentFundWei);
