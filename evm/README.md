# DecExam on EVM

The DecExam on-chain program, ported from Solana/Anchor (`programs/decexam`)
to Solidity for Avalanche. One contract, no owner, not upgradeable.

- `contracts/DecExam.sol`: every instruction of the Rust program, one function each
- `contracts/libraries/ResultsMerkle.sol`: the results tree, byte-for-byte the tree `merkle.rs` builds
- `contracts/interfaces/IDecExam.sol`: types, events, errors
- `test/`: ports of the Rust integration tests, plus the cross-language hash vectors
- `ignition/`, `scripts/`: deployment, verification, frontend export, smoke test

## Quick start

Needs Node 20 or newer.

```bash
cd evm
npm install
npm test            # 102 tests, about ten seconds
npm run test:gas    # the same, with a per-function gas table
```

## Run it locally with the web app

```bash
# Terminal 1: a local chain (chain id 31337), leave running
npm run node

# Terminal 2
npm run deploy:local   # deploys and writes the address + ABI into app/web
npm run smoke:local    # a complete exam against it, about 90 seconds

cd ../app/web
npm install
npm run verify:evm     # the same exam, driven through the browser's client code
```

`deploy:local` writes three things into `app/web/src/evm/generated/`: `abi.ts`,
`deployments.json` (address and deploy block per chain id) and the TypeChain
bindings. The app reads its chain from one variable, `VITE_EVM_NETWORK`
(`localhost` or `fuji`, see `app/web/.env.example`), and looks the address up
in `deployments.json`.

A local node starts from an empty chain each time, so rerun `deploy:local`
after restarting it.

## Deploy to Avalanche Fuji

Fuji is chain id `43113`, RPC `https://api.avax-test.network/ext/bc/C/rpc`,
explorer <https://testnet.snowtrace.io>.

1. **Make a deployer wallet and fund it.** Use a throwaway wallet, not one that
   holds real funds. Get test AVAX from <https://core.app/tools/testnet-faucet>
   (deployment costs well under 0.01 AVAX at current Fuji gas prices).

2. **Configure.**

   ```bash
   cp .env.example .env
   # then set DEPLOYER_PRIVATE_KEY in .env
   ```

   `SNOWTRACE_API_KEY` is optional. `MAX_STUDENT_FUND_AVAX` sets the
   per-student funding cap that is fixed into the contract (default `0.05`).

3. **Deploy and verify, one command.**

   ```bash
   npm run deploy:fuji
   ```

   This deploys through Hardhat Ignition, records the address in
   `app/web/src/evm/generated/deployments.json` under `43113`, and verifies the
   source on Snowtrace. It is safe to rerun: Ignition keeps a journal in
   `ignition/deployments/chain-43113` and reuses the deployed contract. Commit
   that folder and `deployments.json`.

   If verification times out (the explorer can lag a new contract), the
   contract is still deployed; retry with `npm run verify:fuji`.

4. **Run an exam against it.**

   ```bash
   npm run smoke:fuji
   ```

   Creates a session, registers and funds a fresh student wallet, runs a
   75-second exam, reveals, scores, publishes and verifies the certificate
   on-chain, printing every transaction hash. To exercise the browser's own
   client code against Fuji as well:

   ```bash
   cd ../app/web
   EVM_NETWORK=fuji EVM_PRIVATE_KEY=0x... npm run verify:evm
   ```

   (PowerShell: `$env:EVM_NETWORK='fuji'; $env:EVM_PRIVATE_KEY='0x...'; npm run verify:evm`)

5. **Point the app at Fuji.** Set `VITE_EVM_NETWORK=fuji` in
   `app/web/.env.local`. Nothing else changes.

## How the Solana design maps

| Solana | Here |
|---|---|
| `TestSession` PDA, seeds `["session", authority, test_id]` | `sessionId = sha256("DECEXAM_SESSION_V1" ‖ chainId ‖ contract ‖ authority ‖ testId)`, see `sessionIdOf` |
| `StudentRegistration`, `CandidateSubmission`, `ResultsAccumulator` accounts | mappings keyed by `sessionId`; read with `getCandidateByRoll`, `getCandidate`, `getRoster`, `getAccumulator` |
| `init` fails if the account exists | `SessionAlreadyExists`, `RollNumberTaken`, `CandidateAlreadyRegistered`, `ResultsAlreadyOpened` |
| account not found | `SessionNotFound`, `NotRegistered`, `ResultsNotOpened` |
| `authority` + `payer` signers, `rent_payer`, `RentPayerKind` | `msg.sender` is the authority; no rent, so nothing to refund |
| `fund_lamports` | `msg.value`, forwarded to the candidate, capped by `maxStudentFundWei` |
| several instructions in one transaction | `registerStudents`, `scoreSubmissions`, `closeCandidates`, and `multicall` for mixed bundles |
| `getProgramAccounts` scans | `getSessions`, `getSessionIdsByAuthority`, `getRoster`, `findRegistrations` |
| `emit!` / `emit_cpi!` | ordinary events, `sessionId` indexed, same names and fields |
| closing an account | deleting storage; a closed session id can never be reused |

Unchanged, byte for byte: the answer-key commitment
(`sha256("DECEXAM_KEY_V2" ‖ u32le(count) ‖ key ‖ salt)`), the content-key
commitment, the result leaf, the Merkle tree and the published root. All use
SHA-256 and little-endian integers. The one substitution is identity: a leaf's
32-byte `test_session` field holds the `sessionId`, and its 32-byte `candidate`
field holds the address left-padded with zeros. The tests pin the contract to
the vectors the Rust program printed.

### Deliberate differences from the Rust program

- **Payer merged into authority.** `registerStudent` and `openResults` are
  authority-only.
- **Closed session ids are retired.** Re-creating a session at the same
  `(authority, testId)` is refused, so leftover candidate records can never
  attach to a new exam.
- **The 65,536th registration is refused** (`TooManyItems`). The Rust program
  saturates its `u16` counter there, which would leave that session
  unpublishable; the results tree holds 65,535 leaves either way.
- **The zero address cannot be a candidate** (`InvalidCandidate`).
- **`verifyResult` is new**: a certificate can be checked by a contract call.

### Gas (worst case, a 120-question paper)

| Call | Gas |
|---|---|
| `registerStudents`, per student | ~151,000 |
| `submitAnswers`, one answer (first / change) | ~83,000 / ~49,000 |
| `submitAnswers`, all 120 at once | ~600,000 |
| `submitTest` | ~29,000 |
| `scoreSubmissions`, per student | ~240,000 |
| `publishResults` | ~107,000 |

Fuji's block gas limit is 32M. The client helpers in
`app/web/src/evm/batching.ts` send 30 registrations or 20 scores per
transaction.
