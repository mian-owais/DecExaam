/**
 * The switch for "this dev server has no backend at all".
 *
 * `vite dev` on the local Hardhat network normally runs the real `/api`
 * handlers itself, on an in-process database (see devApi.ts), so the app
 * behaves as it does when deployed and this is `false`.
 *
 * Setting `VITE_LOCAL_API=off` turns that backend off. The creator flow
 * would then be unreachable -- `/create` is gated on an approved creator
 * account, and approval lives in the database -- so in that one
 * configuration creatorAuth.tsx and teacherAuth.ts treat the connected
 * wallet as an approved creator without calling the API, and exam codes
 * are kept in browser storage. All three conditions must hold:
 *
 *   - `import.meta.env.DEV`: true under `vite dev`, and replaced by the
 *     literal `false` in every `vite build`, so the bypass is not merely
 *     disabled in a production bundle, it is compiled out of it.
 *   - the app is configured for the local Hardhat network (name and
 *     chain id 31337). A dev server pointed at Fuji talks to real state
 *     and gets no bypass.
 *   - `VITE_LOCAL_API=off`.
 *
 * Nothing on-chain is weakened by this: the contract checks who may do
 * what regardless. It skips the *off-chain* approval and bookkeeping
 * only.
 *
 * LOCAL DEVELOPMENT ONLY. Do not add conditions that could make this
 * true in a deployed build.
 */

import { EVM_NETWORK } from "./evm/config";
import { devWalletAllowed } from "./evm/signers";

export const isLocalDev: boolean = import.meta.env.DEV === true && devWalletAllowed(EVM_NETWORK) && import.meta.env.VITE_LOCAL_API === "off";
