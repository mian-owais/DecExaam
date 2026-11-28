# DecExam

DecExam's primary aim is to replace the centralized, opaque exam pipeline
run by testing agencies like Pakistan's NTS (National Testing Service) and
ETEA (Educational Testing and Evaluation Agency) with one that anyone can
independently audit — a decentralized exam platform on Avalanche (an EVM
contract, ported from the project's original Solana program). An exam
authority (a testing agency, a university admissions office, or just a
teacher) authors a multiple-choice / true-false test with an answer key
that's hash-committed on-chain *before* the exam opens; candidates take
the exam with nothing but a roll number and the exam code on their admit
slip — no wallet, no popups, no gas to manage; scoring is immediate,
deterministic, and fully on-chain once the answer key is revealed. Anyone
can independently verify the revealed answer key against its pre-exam
commitment, and every scored candidate's result is a leaf of a Merkle tree
whose root the contract stores — a completion certificate that can be
verified without ever trusting the issuing authority's own servers.

## Why

Centralized testing agencies concentrate every part of an exam's
integrity — the question paper, the answer key, the scoring, the results,
the certificates — inside one organization's private systems, and
candidates are simply expected to trust the outcome. That model has real,
recurring failure modes: question papers leaking before the exam, answer
keys quietly "corrected" after results are already published with no way
to prove what the original key actually said, opaque or delayed result
compilation with no audit trail, and a single point of control that
concentrates a lot of power — and a lot of room for error or misconduct —
in one place, with an appeals process candidates have to trust rather than
verify.

DecExam's answer to each of those is a specific piece of the design, not a
vague promise:

- **Can't leak the key early, can't change it later.** The answer key is
  committed as a `sha256` hash before the exam opens and only revealed
  after it closes — the commit-reveal scheme makes both a pre-exam leak
  and a post-exam "correction" cryptographically detectable, not just
  procedurally forbidden.
- **Scoring isn't something you take the agency's word for.** Once the key
  is revealed, scoring runs as a deterministic contract function — the
  same rules apply to every candidate, and the logic is public, not a
  black box inside someone's backend.
- **Results and certificates verify independently of the issuer.** Anyone
  can recompute the commitment hash themselves and confirm it matches, or
  check a certificate's Merkle proof against the results root the contract
  stores (or have the contract check it, `verifyResult`) — no need to
  trust that the agency's own portal is still up, unaltered, or honest.
- **No single database to lose, tamper with, or play favorites in.** The
  system of record is a contract anyone can audit, not one administrator's
  private records.

This repo is a working reference implementation of that model at
classroom scale — the same primitives (commit-reveal answer keys, on-chain
deterministic scoring, independently verifiable certificates) are exactly
what a larger, multi-institution testing body would need too. What's out
of scope *here* is the operational scale-up — a real storage backend
instead of the local mock standing in for IPFS/Arweave, a production
security review — not the core trust model itself.

## How it works

This walkthrough uses "teacher" and "student" since that's what the app's
own UI calls the two roles, but the same steps apply whether the authority
running it is a single teacher or a testing agency administering a
national exam — nothing here is classroom-specific except the labels.

1. **Create** — a teacher builds the test in the browser, sets a signer
   threshold, a scheduled start time, and a shared exam duration.
   Questions can be typed in by hand, imported from a CSV question bank
   (a filled-in copy of the template the page offers for download), or
   generated with AI (see [Authoring questions](#authoring-questions)) —
   all three land in the same editable review list, so nothing reaches
   the chain without a final check. The question paper is encrypted
   client-side and only the ciphertext is uploaded to storage; a `sha256`
   commitment of the plaintext paper, a `sha256` commitment of its
   decryption key, and a commitment of the answer key all go on-chain.
   Neither the plaintext paper's decryption key nor the plaintext answer
   key ever touch the chain until their respective reveal.
2. **Register** — the teacher registers students by **name and roll
   number**, and nothing else. A roll number can be registered once per
   session: the contract refuses a duplicate (`RollNumberTaken`). A
   student is identified on-chain by `(session id, roll number)` and the
   address of their derived exam wallet, and nothing else — no government
   ID, no ID hash (see
   [No government ID on-chain](#no-government-id-on-chain)). Registering a
   class takes **one wallet approval per batch**, not one per student —
   `registerStudents` takes many students in one transaction (the app
   sends 30 at a time), and the same transaction forwards a small, capped
   amount of AVAX to each student's exam wallet to pay for their gas. Each
   student is issued an exam code. For larger classes, a downloadable CSV template
   (name + roll number) can be filled in offline in any spreadsheet app
   and re-uploaded, into that same review list.

   Alternatively, a student can skip the teacher entirely for the initial
   step: create their own DecExam account (email + password), browse
   currently open tests, and send a join request. The teacher reviews
   incoming requests and batch-approves them the same way — approving
   still ends in the exact same `registerStudents` call as manual
   entry, so there's no separate, weaker on-chain path for self-service
   students. See [Self-service student accounts](#self-service-student-accounts)
   below for how this stays additive to, not a replacement for, the
   on-chain trust model.
3. **Unlock** — enough of the configured multi-sig signers approve, and
   once the scheduled start time arrives, unlocking is permissionless:
   anyone can trigger it once both conditions are met. This opens one
   shared exam window for every student. The teacher then reveals the
   question paper's decryption key from the dashboard, verified on-chain
   against its commitment from step 1 — only after this can students
   actually decrypt and read the paper.
4. **Take the test** — a student enters their name, roll number and exam
   code (their *only* credentials — see the security note in
   [app/web/README.md](app/web/README.md)) and gets every question at
   once: free navigation, revisit and change answers, no wallet friction.
   Their signing key is derived deterministically from the session id,
   the roll number and the exam code, so the same code always
   reconstructs the same wallet, on any device, with nothing stored
   client-side. A submission locks the instant the student clicks
   **Submit test** or the exam window closes, whichever comes first. A
   student who registered via a DecExam account and was approved doesn't
   re-enter anything — logging back in takes them straight to their test.
5. **Score** — after the window closes, the teacher ends the test; enough
   configured signers approve the reveal (a separate multi-sig threshold
   from unlock's, since this is the single most sensitive action in the
   contract); the teacher then reveals the answer key (verified on-chain
   against the commitment from step 1) and scores students — again batched
   into as few wallet approvals as possible. Each scored result is
   appended to a Merkle tree, and once every registered student has been
   scored the tree's root is published on the session.
6. **Results** — the results page shows the pre-test commitment to anyone
   (no wallet, no lookup needed), then, once revealed, recomputes the
   commitment from the revealed key and salt client-side and confirms it
   matches —
   proof the key wasn't swapped after the exam. Below that, a student
   looks up their own per-question breakdown and total score with their
   name and roll number. Further down, a "Class results" table lists every
   registered student's score at once — no roll number needed, public to
   anyone with the link, and downloadable as a single CSV file for
   publishing or archiving, the same way a testing agency would post a
   results gazette.
7. **Certificate** — there is nothing to issue. Once results are
   published, every student in them has a certificate: a Merkle proof
   that their result is in the tree whose root the contract stores (see
   the design note below). The certificate page rebuilds that proof from
   the contract's event log, checks it in the browser, and separately asks
   the contract to check it (`verifyResult`). The downloadable file (PNG
   or JPEG) prints the session id and the candidate's address in full and
   carries a QR code that leads back to the same proof, so anyone can
   later upload that file — or scan a printout — on the certificate page
   to re-verify it against the chain. Both the certificate and the class
   result sheet carry the creator's own brand name and logo where one is
   configured.

## Repo layout

```
evm/                      the DecExam contract (Solidity, Hardhat) — all on-chain
                          logic for the deployed app (see evm/README.md)
  contracts/DecExam.sol   one function per instruction of the original program
  contracts/interfaces/   types, events, errors (IDecExam.sol)
  test/                   contract tests, plus cross-language hash vectors

programs/decexam/         the original Anchor program (Rust), kept as the
                          reference implementation the contract was ported from
  src/instructions/       one file per instruction
  src/state.rs            account definitions, size-bounding constants
  src/errors.rs           program error codes
  tests/                  litesvm-based integration tests

app/web/                  React + ethers browser app (see app/web/README.md)
  api/                    Vercel serverless functions — student accounts,
                          discovery/join-requests, teacher approval, blog,
                          storage, and the RPC relay (Postgres via Drizzle;
                          all additive to the on-chain flow)
  src/db/schema.ts        Drizzle schema for the above
  src/chain.ts            the app's chain layer: provider, contract handle,
                          session reads, sending transactions
  src/evm/                network table, generated ABI + deployment addresses,
                          wallets, batching, result proofs
app/web-solana-backup/    the original Solana web app, preserved unchanged
app/                      local surfpool validator launcher for the Solana
                          program (`npm run validator`); not used by app/web
```

## On-chain instructions

The functions of `evm/contracts/DecExam.sol`. Each corresponds to an
instruction of the original Solana program; `evm/README.md` has the
mapping and the deliberate differences.

| Function | Caller | Purpose |
|---|---|---|
| `initializeTestSession` | authority | Create a session: signer set, thresholds, schedule, dispute window, content hash, answer-key commitment |
| `approveUnlock` | any configured signer | Cast one multi-sig approval |
| `unlockSession` | anyone (permissionless) | Opens the exam window once threshold + start time are both met |
| `revealContentKey` | authority | Publish the question paper's decryption key, verified against its on-chain commitment, once unlocked |
| `registerStudent` / `registerStudents` | authority | Allot a unique roll number to a student's exam wallet — `(roll number, name, candidate address)` — and forward `msg.value` to that wallet for gas, capped per student |
| `removeStudent` | authority | Remove a registration before the session is unlocked |
| `submitAnswers` | student (derived key) | Upsert answers for any questions, any order, until locked |
| `submitTest` | student (derived key) | Lock a submission early |
| `endTest` | anyone (permissionless) | Close the session once the exam window has elapsed |
| `approveReveal` | any configured signer | Cast one multi-sig approval to reveal the answer key — independent from `approveUnlock` |
| `revealAnswerKey` | authority | Publish the answer key, once threshold `approveReveal` approvals are in, verified against the on-chain commitment |
| `openResults` | authority | Open the session's results tree; must land before any scoring |
| `scoreSubmission` / `scoreSubmissions` | anyone (permissionless) | Compare a submission against the revealed key, record the score, and append the result to the results tree |
| `publishResults` | anyone (permissionless) | Write the results root onto the session once every registered candidate has been scored |
| `extendDisputeWindow` | authority | Lengthen the dispute window (increase only) |
| `closeCandidate` / `closeCandidates` | anyone (permissionless) | Delete a candidate's registration and paper after the dispute window; the `ResultLeafAppended` event remains as the record |
| `closeSession` | authority | Close an unused draft, or a finished exam whose dispute window is over. The session id can never be used again |
| `multicall` | — | Run several of the above in one atomic transaction, as the same caller |
| `verifyResult` | view | Check a result's Merkle proof against the session's published root |

Every function that changes a session's state also emits an event
(`SessionInitialized`, `SessionUnlocked`, `ContentKeyRevealed`,
`AnswerKeyRevealed`, `StudentRegistered`, `StudentRemoved`,
`ResultLeafAppended`, `ResultsPublished`, `CandidateClosed`,
`SessionClosed`) — the creator-only **Audit log** page reconstructs a
session's full history straight from these, independent of this browser's
own local activity log.

## Getting started

Requires Node.js (20 or newer for `evm/`). No wallet extension is needed
for a local run: on a local node the app offers a built-in development
wallet.

```bash
# Terminal 1 — a local Hardhat node (chain id 31337), leave running
cd evm
npm install
npm run node

# Terminal 2 — deploy the contract; writes its address and ABI into app/web
cd evm
npm run deploy:local

# Terminal 3 — the browser app
cd app/web
npm install
npm run dev
```

Then open the printed local URL and follow the flow above. See
[app/web/README.md](app/web/README.md) for wallet setup and a full
walkthrough of each page, and [evm/README.md](evm/README.md) for the
contract itself and for deploying to Avalanche Fuji (chain id 43113).

> A local node starts from an empty chain each time, so rerun
> `npm run deploy:local` after restarting it.

### Tests

```bash
cd evm && npm test        # the contract's tests (see evm/README.md)
cd app/web && npm test    # browser app: 295 tests, all passing
```

`cd app/web && npm run verify:evm` additionally drives a complete exam
against the local node through the browser's own client code.

The original Solana program and its litesvm tests remain in `programs/`
(`anchor build`, then `cargo test --tests`); they are the reference the
contract was ported from and are not needed to run the app.

### Configuration

The browser app runs against a local Hardhat node with no configuration.
Two groups of environment variables matter beyond that.

**Chain and RPC** (build-time, `VITE_`-prefixed — these reach the public
bundle, so none of them may hold a secret; see `app/web/.env.example`):

| Variable | Purpose |
|---|---|
| `VITE_EVM_NETWORK` | `localhost` (the default: a Hardhat node at `http://127.0.0.1:8545`, chain id 31337) \| `fuji` (Avalanche Fuji C-Chain, chain id 43113) |
| `VITE_EVM_RPC_URL` | Optional RPC URL for that chain, replacing the public endpoint. Public, so not a keyed provider URL |

The contract address is not configuration: it is read from
`app/web/src/evm/generated/deployments.json`, which the deploy script in
`evm/` writes.

**Server-side** (never exposed to the browser), set on the Vercel project
`app/web` deploys to:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres, e.g. [Neon](https://neon.tech) — student accounts, join requests, listings, blog |
| `AUTH_JWT_SECRET` | Signs session tokens |
| `ID_ENCRYPTION_KEY` | Encrypts the ID number a student supplies **to their own DecExam account** at rest. Nothing on-chain uses it |
| `EVM_NETWORK` | The chain the backend reads for its own contract checks: `localhost` or `fuji` (anything else is treated as `fuji`). Must name the same chain as `VITE_EVM_NETWORK` |
| `EVM_RPC_URL` | Optional. The backend's RPC URL for that chain and the upstream the `/api/rpc` relay forwards to; may hold a provider key |
| `BLOB_BASE_URL` | [Vercel Blob](https://vercel.com/docs/storage/vercel-blob) store for encrypted question papers, in place of the local dev mock (`api/storage/[key].ts`) |

The self-service student-account system is entirely optional and
additive — the on-chain flow works with none of it configured. It is what
`/student/register`, `/join` and teacher-side registration *requests*
need.

> **Serverless function budget.** Vercel's Hobby plan caps a deployment at
> **12 functions**, and `app/web/api/` sits at exactly 12. That is why
> several routes dispatch on a path or query parameter
> (`api/auth/[action].ts`, `api/tests/meta.ts?resource=…`) rather than
> taking a file each. Adding a new endpoint means extending an existing
> handler, or raising the plan. Files prefixed `_` (`_db.ts`, `_auth.ts`,
> `_crypto.ts`, `_evm.ts`, `_ids.ts`, `_walletAuth.ts`) are shared modules, not
> functions, and don't count against the cap.
>
> This is also why OpenRouter sign-in uses OAuth **PKCE** rather than a
> server-side code exchange: PKCE is designed for public clients, so it
> needs no client secret and therefore no callback endpoint. The whole
> flow is browser-side (`src/ai/pkce.ts` plus the `/auth/callback` route),
> and the deployment stays at 12/12.

## Design notes

- **Question secrecy is actually confidential, not just an app-level
  gate.** The question paper is encrypted client-side (AES-256-GCM) before
  upload, so the storage layer only ever holds ciphertext — safe to serve
  to anyone at any time. The decryption key is committed on-chain
  (`sha256(key)`) at creation and withheld until the teacher explicitly
  calls `revealContentKey` post-unlock, the same commit-reveal shape
  already used for the answer key; the plaintext hash committed alongside
  it is then checked client-side once the key is revealed (results/take
  pages recompute `sha256` of the decrypted paper and compare), so a
  tampered upload or wrong key is caught rather than silently rendered.
- **Minimal on-chain storage.** Both the revealed answer key and every
  submitted answer are small bounded byte buffers (an option index, a
  boolean) — never hashes, since a hash per answer would be *larger* than
  the answer itself. Only the answer key as a whole is commitment-hashed
  at creation.
- **No wallet for students.** A classroom of students shouldn't need a
  browser extension or AVAX to sit an exam. Each student's key is derived
  from their exam code, and the creator funds that wallet's gas at
  registration (capped per student by the contract). The tradeoff — a
  roll number plus exam code is a bearer credential — is deliberate and
  documented in [app/web/README.md](app/web/README.md).
- **No rent, so nothing to refund.** The Solana program charged rent for
  every account and recorded who had paid it so it could be returned.
  Contract storage has no rent: registration costs gas once, and closing
  a candidate or a session deletes storage without a refund to route.
- **A certificate is a Merkle proof, not a token and not a stored
  record.** Scoring appends each result — session, candidate, roll
  number, name, score, answers, timestamps — as a leaf of the session's
  results tree, and `publishResults` stores the root. A certificate is a
  proof that one leaf is in that tree. No mint, no per-student
  certificate storage; it won't show up in a wallet's NFT tab or trade
  on a marketplace, but anyone can verify it the same way as everything
  else here: rebuild the leaf from the `ResultLeafAppended` event, hash
  up to the root, and compare with what the contract holds — or call
  `verifyResult` and let the contract do it. The events are what make
  this durable: candidate records can be closed after the dispute
  window, and the root alone proves nothing without the leaves.
- **Answer-key verification reuses the existing commit-reveal, it doesn't
  add new cryptography.** The salt used in
  `sha256("DECEXAM_KEY_V2" || u32le(question_count) || key || salt)` is
  stored on the session once reveal succeeds, so the results page can fetch the
  revealed key + salt + commitment and recompute the same hash
  client-side with the same `answerKeyCommitment()` helper the teacher's
  browser used to create it — no server, no trusted third party.

### No government ID on-chain

Earlier versions registered a student as name + CNIC (or equivalent
government ID), storing `sha256(normalized CNIC)` on-chain and using a
`CnicMarker` PDA to make a duplicate ID within a session an
`init`-constraint violation.

**That is gone — both the field and the marker account.** A registration
is now `(session id, roll number)` plus a display name and the exam
wallet's address, and the contract refuses a second registration under
the same roll number. The reasons:

- A hash is not anonymity. The space of valid national ID numbers is small
  and structured enough to enumerate, so `sha256(CNIC)` on a public,
  permanent ledger is a lookup table away from the ID itself.
- It bought one property — "the same person can't register twice under two
  roll numbers in one session" — at the cost of putting a nationally
  unique identifier for every candidate on-chain forever. Roll-number
  uniqueness, which the contract already enforces, covers the failure that
  actually matters operationally.
- A teacher checking physical ID at the exam hall was always the real
  control. The chain was duplicating it, not providing it.

An ID number is still collected by the optional self-service account
system, but it lives only in Postgres, encrypted at rest, and is never
hashed onto the chain.

### RPC access

The app talks to the chain through one shared ethers provider, set up in
`app/web/src/chain.ts`; every page reads through it, and student and
development wallets send through it. (A browser wallet sends through its
own provider, and is switched to the same chain on connect.)

- **Where the endpoint comes from.** `VITE_EVM_NETWORK` picks the chain
  and its public endpoint (`src/evm/network.ts`); `VITE_EVM_RPC_URL`
  replaces the endpoint. A `VITE_`-prefixed variable is compiled into the
  public bundle, so it can never hold a provider key.
- **The relay.** `api/rpc.ts` is a JSON-RPC relay that keeps a provider
  URL and its key in the server-only `EVM_RPC_URL`. It is pinned to that
  one upstream, allows a fixed list of methods, and is rate limited; with
  `EVM_RPC_URL` unset it answers 503. The backend's own contract reads
  (`api/_evm.ts`) use the same variable, falling back to the public
  endpoint.
- **Log queries are windowed.** Public endpoints cap the block span of
  one `eth_getLogs` call (2048 blocks is the limit configured for Fuji),
  so result leaves and the audit log are fetched in windows, and the
  results pages narrow the search to the blocks between an exam's start
  and the publication of its results.

### Confirmation

A write is reported as done once its transaction has a receipt (one
confirmation). ethers estimates gas before a transaction is signed, so a
call the contract would refuse fails with the contract's own error before
the wallet is ever asked to approve it.

### Authoring questions

All three paths produce the same `Draft[]` and land in the same editable
list, so nothing differs downstream — including the final review before
anything is signed.

- **By hand** — add a multiple-choice or true/false question and fill it
  in. These two are the only question types the app supports; the on-chain
  answer representation is a bounded byte buffer and is not itself limited
  to them, but nothing else is implemented end to end.
- **CSV question bank** — for a bank that already exists (a previous
  paper, an export from another tool, something bought in). The Import
  panel offers a template to download; filling it in and re-uploading
  brings the questions in verbatim, which is the point — a purchased bank
  needs its exact wording and distractors, not a rephrasing. Malformed
  rows are skipped individually with a specific reason rather than failing
  the whole upload, so a 200-question export with 3 bad rows still lands
  the other 197.
- **AI generation** — optional, and always with the creator's own free
  account. Two providers: **OpenRouter**, connected by a one-click OAuth
  sign-in with no API key to paste, and **Google Gemini**, using a pasted
  key. Either way the request goes from the creator's browser straight to
  the provider and is never held by DecExam. If the chosen provider is
  rate limited or unavailable the other is tried automatically, and the
  panel says which one answered. It produces multiple-choice questions
  only; true/false ones are added by hand. Generated questions are drafts
  like any other and are meant to be reviewed before use. Note that
  OpenRouter's free models may route prompts to providers that train on
  them, which matters if the source material is a live exam paper; the
  opt-out is in the creator's own OpenRouter privacy settings.

### Self-service student accounts

An additive path to the manual "teacher enters name + roll number" flow
above, for the common case where students should be able to find and
request a test themselves rather than waiting to be handed a roll number.

- **A DecExam account is not an on-chain identity.** It's an ordinary
  email + `bcrypt`-hashed password account in Postgres, used only to
  browse open tests and track a student's own join requests — it never
  substitutes for the derived, wallet-less roll-number identity
  `TakeTest.tsx`/`ResultsPage.tsx` actually use on-chain. Approving a
  request still calls the contract's real `registerStudents` function,
  so a self-service registration is indistinguishable on-chain from a
  teacher-entered one.
- **ID numbers are encrypted at rest and never reach the chain.** A
  student's ID is stored AES-256-GCM encrypted (`ID_ENCRYPTION_KEY`) and
  shown to a teacher only masked. It exists so a teacher can tell two
  students with the same name apart when approving, and for the physical
  check at the exam hall — it is not part of on-chain registration (see
  [No government ID on-chain](#no-government-id-on-chain)).
- **No separate registration-window setting.** Self-service registration
  is simply open until the test's own on-chain `startTime` — one fewer
  piece of config to keep in sync with the exam schedule itself, and one
  fewer place a test could accidentally look "open" after it's already
  begun.
- **Teacher-side approval reuses the exact same batching UI/UX as manual
  registration** (`BatchRegisterModal.tsx`) — pending requests are
  reviewed and approved in bulk, one wallet approval per batch, not
  one per student.

### Beyond the exam flow

The app carries some surface that isn't part of the commit-reveal core and
can be ignored when reading the trust model: a public blog
(`api/blog/[action].ts`, `BlogIndex`/`BlogPostDetail`, with an editor for
authorized users), a pricing page, and an admin area (`AdminDashboard`,
`AdminUsers`, `AdminCreators`) for operating the hosted instance. None of
it is required to run an exam.
