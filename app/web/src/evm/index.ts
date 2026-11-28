/**
 * The EVM client layer: everything a page needs to talk to DecExam on
 * Avalanche, with none of it reading the Vite environment. Import
 * `./config` separately for the active network.
 */

export * from "./network";
export * from "./encoding";
export * from "./contract";
export * from "./errors";
export * from "./batching";
export * from "./results";
export * from "./studentWallet";
export * from "./signers";
export { decExamAbi } from "./generated/abi";
export type { IDecExam } from "./generated/typechain";
