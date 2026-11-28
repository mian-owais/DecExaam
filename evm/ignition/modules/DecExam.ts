import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

/**
 * Deploys the one DecExam contract.
 *
 * `maxStudentFundWei` is the per-student funding cap, fixed forever at
 * deployment. The default is 0.05 AVAX; `scripts/deploy.ts` overrides it
 * from `MAX_STUDENT_FUND_AVAX` when that is set.
 */
export const DEFAULT_MAX_STUDENT_FUND_WEI = 50_000_000_000_000_000n; // 0.05 AVAX

export default buildModule("DecExamModule", (m) => {
  const maxStudentFundWei = m.getParameter("maxStudentFundWei", DEFAULT_MAX_STUDENT_FUND_WEI);
  const decExam = m.contract("DecExam", [maxStudentFundWei]);
  return { decExam };
});
