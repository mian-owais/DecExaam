import fs from "node:fs";
import path from "node:path";
import hre from "hardhat";
import DecExamModule, { DEFAULT_MAX_STUDENT_FUND_WEI } from "../ignition/modules/DecExam";
import { EVM_ROOT, exportAbiAndTypes, readDeployments, writeDeployment } from "./lib/frontend";
import { verifyDecExam } from "./lib/verify";

/**
 * Deploy, export to the web app, and (on a public network) verify.
 *
 *   npm run deploy:local   against `npm run node`
 *   npm run deploy:fuji    Avalanche Fuji, needs DEPLOYER_PRIVATE_KEY in .env
 *
 * Deployment goes through Hardhat Ignition, so it is repeatable: running
 * it again on Fuji finds the journal in `ignition/deployments/chain-43113`
 * and reuses the deployed contract instead of deploying a second one.
 */
async function main() {
  const { ethers, network } = hre;
  const { chainId } = await ethers.provider.getNetwork();
  const [deployer] = await ethers.getSigners();
  if (!deployer) {
    throw new Error(`No deployer account for network "${network.name}". Set DEPLOYER_PRIVATE_KEY in evm/.env`);
  }

  const maxStudentFundWei = process.env.MAX_STUDENT_FUND_AVAX
    ? ethers.parseEther(process.env.MAX_STUDENT_FUND_AVAX)
    : DEFAULT_MAX_STUDENT_FUND_WEI;

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Network   ${network.name} (chain id ${chainId})`);
  console.log(`Deployer  ${deployer.address}`);
  console.log(`Balance   ${ethers.formatEther(balance)} AVAX`);
  console.log(`Cap       ${ethers.formatEther(maxStudentFundWei)} AVAX per student`);
  if (balance === 0n) {
    throw new Error("The deployer has no funds. Fuji faucet: https://core.app/tools/testnet-faucet");
  }

  // A local node starts from an empty chain every time it is launched, so
  // a journal from an earlier run describes a contract that no longer
  // exists. Public networks keep theirs: that is what makes a rerun safe.
  const isLocal = network.name === "hardhat" || network.name === "localhost";
  if (isLocal) {
    fs.rmSync(path.join(EVM_ROOT, "ignition", "deployments", `chain-${chainId}`), { recursive: true, force: true });
  }

  const blockBefore = await ethers.provider.getBlockNumber();
  const { decExam } = await hre.ignition.deploy(DecExamModule, {
    parameters: { DecExamModule: { maxStudentFundWei } },
  });
  const address = await decExam.getAddress();

  // A rerun reuses the journalled deployment; make sure it is the one asked for.
  const onChainCap: bigint = await decExam.maxStudentFundWei();
  if (onChainCap !== maxStudentFundWei) {
    throw new Error(
      `The contract already deployed at ${address} has a cap of ${ethers.formatEther(onChainCap)} AVAX, ` +
        `not ${ethers.formatEther(maxStudentFundWei)}. The cap is immutable: to change it, deploy a new ` +
        `contract by removing ignition/deployments/chain-${chainId} first.`
    );
  }

  // A rerun that reused the journalled contract keeps the block already on record.
  const previous = readDeployments()[String(chainId)];
  const reused = !isLocal && previous?.address === address;
  const deployBlock = reused ? previous.deployBlock : await findDeployBlock(address, blockBefore);

  exportAbiAndTypes();
  writeDeployment(chainId, {
    network: network.name,
    address,
    deployBlock,
    maxStudentFundWei: maxStudentFundWei.toString(),
    deployedAt: reused ? previous.deployedAt : new Date().toISOString(),
  });

  console.log(`\nDecExam   ${address}${reused ? "  (already deployed, reused)" : ""}`);
  console.log(`Block     ${deployBlock}`);
  console.log("Exported  app/web/src/evm/generated/{abi.ts,deployments.json,typechain/}");

  if (isLocal) return;

  console.log("\nVerifying on Snowtrace...");
  await verifyDecExam(address, maxStudentFundWei);
  console.log(`\nExplorer  https://testnet.snowtrace.io/address/${address}`);
}

/**
 * First block at which `address` has code, searching only the blocks this
 * run produced. If the node will not answer for a past block, `from` is
 * returned: a slightly early floor for event queries is harmless.
 */
async function findDeployBlock(address: string, from: number): Promise<number> {
  const { ethers } = hre;
  try {
    let lo = from;
    let hi = await ethers.provider.getBlockNumber();
    if ((await ethers.provider.getCode(address, lo)) !== "0x") return lo;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await ethers.provider.getCode(address, mid)) === "0x") lo = mid + 1;
      else hi = mid;
    }
    return lo;
  } catch {
    return from;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
