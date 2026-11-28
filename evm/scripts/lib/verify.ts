import hre from "hardhat";

/**
 * Verifies DecExam's source on Snowtrace (Routescan).
 *
 * Retries, because the explorer's indexer often has not seen a contract
 * yet in the first seconds after it is deployed, and treats "already
 * verified" as success so the command can be rerun freely.
 */
export async function verifyDecExam(address: string, maxStudentFundWei: bigint, attempts = 5): Promise<boolean> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await hre.run("verify:verify", {
        address,
        constructorArguments: [maxStudentFundWei],
        contract: "contracts/DecExam.sol:DecExam",
      });
      console.log("Verified on Snowtrace.");
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/already verified/i.test(message)) {
        console.log("Already verified on Snowtrace.");
        return true;
      }
      if (attempt === attempts) {
        console.error(`Verification failed after ${attempts} attempts:\n${message}`);
        console.error("The contract is deployed and usable. Retry later with: npm run verify:fuji");
        return false;
      }
      console.log(`Verification attempt ${attempt} failed, retrying in 15s...`);
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
  return false;
}
