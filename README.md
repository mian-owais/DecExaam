# DecExam

A decentralized exam platform on Solana. Teachers author multi-type tests
(MCQ, true/false, fill-in-the-blank, matching) with an answer key that's
hash-committed on-chain; students take the exam with nothing but a roll
number — no wallet, no popups, no gas to manage; scoring is immediate,
deterministic, and fully on-chain once the answer key is revealed. Anyone
can independently verify the revealed answer key against its pre-test
commitment, and scored students get a lightweight on-chain completion
certificate.

## Why

Traditional exam software puts a school's academic record in one
administrator's database. DecExam moves the parts that matter — *who
took what test, what did they answer, what did they score* — onto a
program anyone can audit, while keeping question content and per-answer
detail off-chain (swappable to IPFS/Arweave) so the chain only stores what
it needs to: commitments, roll calls, and final scores.

## How it works

1. **Create** — a teacher builds the test in the browser (any question
   type, mixed freely), sets a signer threshold, a scheduled start time,
   and a shared exam duration. The question paper is uploaded to storage;
   only a `sha256` commitment of the answer key and a content hash of the
   paper go on-chain. The plaintext answer key never touches the chain
   until reveal.
2. **Register** — the teacher registers students by name; each gets the
   next unique roll number (PDA-seeded, so duplicates are impossible by
   construction). Registering a whole class takes **one wallet approval**,
   not one per student — instructions are batched into as few transactions
   as Solana's size limit allows.
3. **Unlock** — enough of the configured multi-sig signers approve, and
   once the scheduled start time arrives, unlocking is permissionless:
   anyone can trigger it once both conditions are met. This opens one
   shared exam window for every student.
4. **Take the test** — a student enters their roll number (their *only*
   credential — see the security note in [app/web/README.md](app/web/README.md))
   and gets every question at once: free navigation, revisit and change
   answers, no wallet friction. Their identity is derived deterministically
   from `sha256(session_pda || roll_number)`, so the same roll number
   always reconstructs the same signer, on any device, with nothing stored
   client-side. A submission locks the instant the student clicks
   **Submit test** or the exam window closes, whichever comes first.
5. **Score** — after the window closes, the teacher ends the test, reveals
   the answer key (verified on-chain against the commitment from step 1),
   and scores students — again batched into as few wallet approvals as
   possible, skipping anyone who never submitted.
6. **Results** — the results page shows the pre-test commitment to anyone
   (no wallet, no lookup needed), then, once revealed, recomputes
   `sha256(revealed key || salt)` client-side and confirms it matches —
   proof the key wasn't swapped after the exam. Below that, a student
   looks up their own per-question breakdown and total score with just
   their roll number.
7. **Certificate** — once a student is scored, the teacher can issue a
   completion certificate (batched across the whole class, same as
   scoring). It's a lightweight on-chain record, not a tradeable
   token — see the design note below. The downloadable file (PNG or JPEG)
   embeds its own on-chain certificate address, so anyone can later upload
   that same file back into the certificate page to re-verify it against
   the chain — no
   need to know the session or roll number.

## Repo layout

```
programs/decexam/         Anchor program (Rust) — all on-chain logic
  src/instructions/       one file per instruction
  src/state.rs            account definitions, size-bounding constants
  src/errors.rs           program error codes
  tests/                  litesvm-based integration tests (33 tests)

app/                      TypeScript CLI demo client (see app/README.md)
app/web/                  React + wallet-adapter browser app (see app/web/README.md)
```

## On-chain instructions

| Instruction | Signer | Purpose |
|---|---|---|
| `initialize_test_session` | authority | Create a session: signer set, threshold, schedule, content hash, answer-key commitment |
| `approve_unlock` | any configured signer | Cast one multi-sig approval |
| `unlock_session` | anyone (permissionless) | Opens the exam window once threshold + start time are both met |
| `register_student` | authority | Allot a unique roll number to a student |
| `submit_answer` | student (derived key) | Upsert an answer for any question, any order, until locked |
| `submit_test` | student (derived key) | Lock a submission early |
| `end_test` | anyone (permissionless) | Close the session once the exam window has elapsed |
| `reveal_answer_key` | authority | Publish the answer-key table, verified against the on-chain commitment |
| `score_submission` | anyone (permissionless) | Compare a submission against the revealed key and record the score |
| `issue_certificate` | authority | Issue a completion certificate for a scored candidate |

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
npm install
npm run validator

# Terminal 2 — the browser app
cd app/web
npm install
npm run dev
```

Then open the printed local URL and follow the flow above. See
[app/web/README.md](app/web/README.md) for wallet setup (your extension
needs to be pointed at the local surfnet) and a full walkthrough of each
page, or [app/README.md](app/README.md) for the scripted CLI demo.

> Surfpool deploys the program via a real transaction, so it needs a funded
> payer keypair at `~/.config/solana/id.json` (`solana-keygen new` if you
> don't have one yet) — it airdrops that key SOL automatically at startup.

> **Note:** the CLI demo (`app/`) predates the multi-type-question rewrite
> and still drives the older sequential-question-release flow, so it's out
> of sync with the current program's instruction set. The browser app
> (`app/web`) is the actively maintained client.

## Design notes

- **Question secrecy is integrity-only, not encrypted.** Content is
  uploaded in the clear at creation; the on-chain hash proves it wasn't
  swapped later. The app simply doesn't fetch/render it before unlock —
  an app-level gate, not a cryptographic one. This keeps the design free
  of key management at the cost of a technically sophisticated person with
  the raw storage URI being able to read questions before the official
  unlock time.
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
