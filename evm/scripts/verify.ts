import hre from "hardhat";
import { readDeployments } from "./lib/frontend";
import { verifyDecExam } from "./lib/verify";

/** `npm run verify:fuji`: verify the contract recorded in deployments.json for this network. */
async function main() {
  const { chainId } = await hre.ethers.provider.getNetwork();
  const deployment = readDeployments()[String(chainId)];
  if (!deployment) {
    throw new Error(`No deployment recorded for chain ${chainId}. Run the deploy script first.`);
  }
  const ok = await verifyDecExam(deployment.address, BigInt(deployment.maxStudentFundWei));
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
