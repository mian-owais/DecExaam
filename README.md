# DecExam

DecExam's primary aim is to replace the centralized, opaque exam pipeline
run by testing agencies like Pakistan's NTS (National Testing Service) and
ETEA (Educational Testing and Evaluation Agency) with one that anyone can
independently audit — a decentralized exam platform on Solana. An exam
authority (a testing agency, a university admissions office, or just a
teacher) authors multi-type tests (MCQ, true/false, fill-in-the-blank,
matching) with an answer key that's hash-committed on-chain *before* the
exam opens; candidates take the exam with nothing but a roll number — no
wallet, no popups, no gas to manage; scoring is immediate, deterministic,
and fully on-chain once the answer key is revealed. Anyone can
independently verify the revealed answer key against its pre-exam
commitment, and scored candidates get a lightweight on-chain completion
certificate that can be verified without ever trusting the issuing
authority's own servers.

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
  is revealed, scoring runs as a deterministic on-chain program
  instruction — the same rules apply to every candidate, and the logic is
  public, not a black box inside someone's backend.
- **Results and certificates verify independently of the issuer.** Anyone
  can recompute the commitment hash themselves and confirm it matches, or
  fetch a certificate's on-chain account directly — no need to trust that
  the agency's own portal is still up, unaltered, or honest.
- **No single database to lose, tamper with, or play favorites in.** The
  system of record is a program anyone can audit, not one administrator's
  private records.

This repo is a working reference implementation of that model at
classroom scale — the same primitives (commit-reveal answer keys, on-chain
deterministic scoring, independently verifiable certificates) are exactly
what a larger, multi-institution testing body would need too. What's out
of scope *here* is the operational scale-up — a real storage backend
instead of the local mock standing in for IPFS/Arweave, a funded relayer
for candidate identities instead of auto-airdrop, a production security
review — not the core trust model itself.

## How it works

This walkthrough uses "teacher" and "student" since that's what the app's
own UI calls the two roles, but the same steps apply whether the authority
running it is a single teacher or a testing agency administering a
national exam — nothing here is classroom-specific except the labels.

1. **Create** — a teacher builds the test in the browser (any question
   type, mixed freely), sets a signer threshold, a scheduled start time,
   and a shared exam duration. The question paper is encrypted client-side
   and only the ciphertext is uploaded to storage; a `sha256` commitment of
   the plaintext paper, a `sha256` commitment of its decryption key, and a
   commitment of the answer key all go on-chain. Neither the plaintext
   paper's decryption key nor the plaintext answer key ever touch the
   chain until their respective reveal.
2. **Register** — the teacher registers students by name and CNIC (or
   equivalent government ID); each gets the next unique roll number
   (PDA-seeded, so duplicate roll numbers are impossible by construction).
   Only a hash of the ID goes on-chain, and that hash is itself
   PDA-seeded per session — a second registration under the same ID is
   rejected the same way a duplicate roll number is, without ever putting
   the ID itself on a public, permanent ledger. The plaintext ID stays in
   the registering browser's own storage, for the teacher's own physical
   check at exam time. Registering a whole class takes **one wallet
   approval**, not one per student — instructions are batched into as few
   transactions as Solana's size limit allows. For larger classes, a
   downloadable CSV template (name + CNIC) can be filled in offline in any
   spreadsheet app and re-uploaded — rows load into the same review list as
   manual entry, so nothing reaches the chain without a final check.

   Alternatively, a student can skip the teacher entirely for the initial
   step: create their own DecExam account (email + password), browse
   currently open tests, and send a join request. The teacher reviews
   incoming requests and batch-approves them the same way — approving
   still ends in the exact same `register_student` instruction as manual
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
4. **Take the test** — a student enters their roll number (their *only*
   credential — see the security note in [app/web/README.md](app/web/README.md))
   and gets every question at once: free navigation, revisit and change
   answers, no wallet friction. Their identity is derived deterministically
   from `sha256(session_pda || roll_number)`, so the same roll number
   always reconstructs the same signer, on any device, with nothing stored
   client-side. A submission locks the instant the student clicks
   **Submit test** or the exam window closes, whichever comes first. A
   student who registered via a DecExam account and was approved doesn't
   re-enter anything — logging back in takes them straight to their test.
5. **Score** — after the window closes, the teacher ends the test; enough
   configured signers approve the reveal (a separate multi-sig threshold
   from unlock's, since this is the single most sensitive action in the
   program); the teacher then reveals the answer key (verified on-chain
   against the commitment from step 1) and scores students — again batched
   into as few wallet approvals as possible, skipping anyone who never
   submitted.
6. **Results** — the results page shows the pre-test commitment to anyone
   (no wallet, no lookup needed), then, once revealed, recomputes
   `sha256(revealed key || salt)` client-side and confirms it matches —
   proof the key wasn't swapped after the exam. Below that, a student
   looks up their own per-question breakdown and total score with just
   their roll number. Further down, a "Class results" table lists every
   registered student's score at once — no roll number needed, public to
   anyone with the link, and downloadable as a single CSV file for
   publishing or archiving, the same way a testing agency would post a
   results gazette.
7. **Certificate** — once a student is scored, the teacher can issue a
   completion certificate (batched across the whole class, same as
   scoring). It's a lightweight on-chain record, not a tradeable
   token — see the design note below. The downloadable file (PNG or JPEG)
   embeds its own on-chain certificate address, so anyone can later upload
   that same file back into the certificate page to re-verify it against
   the chain — no need to know the session or roll number.

## Repo layout

```
programs/decexam/         Anchor program (Rust) — all on-chain logic
  src/instructions/       one file per instruction
  src/state.rs            account definitions, size-bounding constants
  src/errors.rs           program error codes
  tests/                  litesvm-based integration tests (45 tests)

app/                      local surfpool validator launcher (`npm run validator`)
app/web/                  React + wallet-adapter browser app (see app/web/README.md)
  api/                    Vercel serverless functions -- self-service student
                          accounts, discovery/join-requests, teacher approval
                          (Postgres via Drizzle; additive to the on-chain flow,
                          see "Self-service student accounts" below)
  src/db/schema.ts        Drizzle schema for the above
```

## On-chain instructions

| Instruction | Signer | Purpose |
|---|---|---|
| `initialize_test_session` | authority | Create a session: signer set, threshold, schedule, content hash, answer-key commitment |
| `approve_unlock` | any configured signer | Cast one multi-sig approval |
| `unlock_session` | anyone (permissionless) | Opens the exam window once threshold + start time are both met |
| `reveal_content_key` | authority | Publish the question paper's decryption key, verified against its on-chain commitment, once unlocked |
| `register_student` | authority | Allot a unique roll number to a student, rejecting a duplicate CNIC hash for this session |
| `submit_answer` | student (derived key) | Upsert an answer for any question, any order, until locked |
| `submit_test` | student (derived key) | Lock a submission early |
| `end_test` | anyone (permissionless) | Close the session once the exam window has elapsed |
| `approve_reveal` | any configured signer | Cast one multi-sig approval to reveal the answer key -- independent from `approve_unlock` |
| `reveal_answer_key` | authority | Publish the answer-key table, once threshold `approve_reveal` approvals are in, verified against the on-chain commitment |
| `score_submission` | anyone (permissionless) | Compare a submission against the revealed key and record the score |
| `issue_certificate` | authority | Issue a completion certificate for a scored candidate |

Every instruction that changes a session's state also emits an on-chain
event (`SessionInitialized`, `SessionUnlocked`, `ContentKeyRevealed`,
`AnswerKeyRevealed`, `StudentRegistered`, `StudentRemoved`,
`CertificateIssued`, `SessionClosed`) -- the creator-only **Audit log** page
reconstructs a session's full history straight from these, independent of
this browser's own local activity log.

## Getting started

Requires the Solana CLI + Anchor toolchain (see [rust-toolchain.toml](rust-toolchain.toml)
and [Anchor.toml](Anchor.toml) for pinned versions), [surfpool](https://surfpool.run)
(used in place of `solana-test-validator` for local runs), and Node.js.

```bash
# Build the program and run the on-chain test suite
anchor build
cargo test --tests

# Terminal 1 — local surfpool surfnet preloaded with the program, leave running
cd app
npm run validator

# Terminal 2 — the browser app
cd app/web
npm install
npm run dev
```

Then open the printed local URL and follow the flow above. See
[app/web/README.md](app/web/README.md) for wallet setup (your extension
needs to be pointed at the local surfnet) and a full walkthrough of each
page.

> Surfpool deploys the program via a real transaction, so it needs a funded
> payer keypair at `~/.config/solana/id.json` (`solana-keygen new` if you
> don't have one yet) — it airdrops that key SOL automatically at startup.

The self-service student-account system (`app/web/api/`) is entirely
optional and additive — the on-chain flow above works with none of it
configured. To run it too (needed for `/student/register`, `/join`,
teacher-side registration *requests*, etc.), set these on the Vercel
project the `app/web` app deploys to: `DATABASE_URL` (a Postgres instance,
e.g. [Neon](https://neon.tech)), `AUTH_JWT_SECRET` and `ID_ENCRYPTION_KEY`
(any long random strings — the latter encrypts stored ID numbers at rest,
see below), and `RPC_ENDPOINT` (a devnet/mainnet RPC the serverless
functions use to read on-chain state and compute the on-chain CNIC hash
server-side). Question-paper storage in production is a connected [Vercel
Blob](https://vercel.com/docs/storage/vercel-blob) store rather than the
local dev mock (`api/storage/[key].ts`).

## Design notes

- **Question secrecy is actually confidential, not just an app-level
  gate.** The question paper is encrypted client-side (AES-256-GCM) before
  upload, so the storage layer only ever holds ciphertext — safe to serve
  to anyone at any time. The decryption key is committed on-chain
  (`sha256(key)`) at creation and withheld until the teacher explicitly
  calls `reveal_content_key` post-unlock, the same commit-reveal shape
  already used for the answer key; the plaintext hash committed alongside
  it is then checked client-side once the key is revealed (results/take
  pages recompute `sha256` of the decrypted paper and compare), so a
  tampered upload or wrong key is caught rather than silently rendered.
- **Minimal on-chain storage.** Both the revealed answer key and every
  submitted answer are small bounded byte buffers (an option index, a
  normalized short word, ordered match indices) — never hashes, since a
  hash per answer would be *larger* than the answer itself. Only the
  answer key as a whole is commitment-hashed at creation.
- **No wallet for students.** A classroom of students shouldn't need a
  browser extension or SOL to sit an exam. The tradeoff — a roll number is
  a bearer credential, not a password — is deliberate and documented in
  [app/web/README.md](app/web/README.md).
- **Certificates are a lightweight on-chain record, not an SPL/NFT
  token.** `issue_certificate` writes a small PDA (score, question count,
  timestamp) — no mint, no token account, no Metaplex metadata. It won't
  show up in a wallet's NFT tab or trade on a marketplace, but it costs a
  fraction of the rent, needs zero new dependencies, and anyone can verify
  it the same way as everything else here: fetch the account and check
  the bytes. A real transferable NFT was considered and explicitly
  deferred — this project's Anchor/Solana versions are new enough that
  Metaplex compatibility isn't verified, and student identities (derived,
  not wallet-held) aren't a secure enough "owner" for something meant to
  be tradeable anyway.
- **Answer-key verification reuses the existing commit-reveal, it doesn't
  add new cryptography.** The salt used in
  `sha256(borsh(revealed_answer_key) || salt)` is persisted on
  `TestSession` once reveal succeeds (previously it only ever existed as
  transient instruction data), so the results page can fetch the revealed
  key + salt + commitment and recompute the same hash client-side with
  the same `answerKeyCommitment()` helper the teacher's browser used to
  create it — no server, no trusted third party.
- **CNIC anti-fraud, same hash-not-plaintext philosophy as everything
  else here.** `register_student` takes `sha256(normalized CNIC)`, never
  the ID itself. A `CnicMarker` PDA seeded on `(test_session, cnic_hash)`
  makes a duplicate ID within one session an `init`-constraint violation —
  the same trick `StudentRegistration` already uses for roll numbers, no
  extra bookkeeping instruction needed. The same ID *can* register again
  in a *different* session (a student sitting multiple exams), since the
  seed includes which session it is. The plaintext ID never leaves the
  registering browser's own storage.

### Self-service student accounts

An additive path to the manual "teacher pastes name + CNIC" flow above,
for the common case where students should be able to find and request a
test themselves rather than waiting to be handed a roll number.

- **A DecExam account is not an on-chain identity.** It's an ordinary
  email + `bcrypt`-hashed password account in Postgres, used only to
  browse open tests and track a student's own join requests — it never
  substitutes for the derived, wallet-less roll-number identity
  `TakeTest.tsx`/`ResultsPage.tsx` actually use on-chain. Approving a
  request still calls the program's real `register_student` instruction,
  so a self-service registration is indistinguishable on-chain from a
  teacher-entered one.
- **ID numbers are encrypted at rest, and a teacher's browser never sees
  the plaintext.** A student's ID (CNIC or equivalent) is stored
  AES-256-GCM encrypted (`ID_ENCRYPTION_KEY`) and shown to a teacher only
  masked. When a teacher approves a request, the server — not the
  browser — decrypts it just long enough to compute
  `sha256(normalized ID)`, the same on-chain hash `register_student`
  expects, and sends only that hash to the browser to sign.
- **No separate registration-window setting.** Self-service registration
  is simply open until the test's own on-chain `start_time` — one fewer
  piece of config to keep in sync with the exam schedule itself, and one
  fewer place a test could accidentally look "open" after it's already
  begun.
- **Teacher-side approval reuses the exact same batching UI/UX as manual
  registration** (`BatchRegisterModal.tsx`) — pending requests are
  reviewed and approved in bulk, one wallet approval for the batch, not
  one per student.
