# DecExam

DecExam's primary aim is to replace the centralized, opaque exam pipeline
run by testing agencies like Pakistan's NTS (National Testing Service) and
ETEA (Educational Testing and Evaluation Agency) with one that anyone can
independently audit — a decentralized exam platform on Solana. An exam
authority (a testing agency, a university admissions office, or just a
teacher) authors a multiple-choice / true-false test with an answer key
that's hash-committed on-chain *before* the exam opens; candidates take
the exam with nothing but a roll number — no wallet, no popups, no gas to
manage; scoring is immediate, deterministic, and fully on-chain once the
answer key is revealed. Anyone can independently verify the revealed
answer key against its pre-exam commitment, and scored candidates get a
lightweight on-chain completion certificate that can be verified without
ever trusting the issuing authority's own servers.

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
   number**, and nothing else. Roll numbers are PDA-seeded, so duplicates
   are impossible by construction rather than by a uniqueness check. A
   student is identified on-chain by `(test_session, roll_number)` and
   nothing else — no government ID, no ID hash (see
   [No government ID on-chain](#no-government-id-on-chain)). Registering a
   whole class takes **one wallet approval**, not one per student —
   instructions are batched into as few transactions as Solana's size
   limit allows. For larger classes, a downloadable CSV template
   (name + roll number) can be filled in offline in any spreadsheet app
   and re-uploaded, into that same review list.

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
4. **Take the test** — a student enters their name and roll number (their
   *only* credentials — see the security note in
   [app/web/README.md](app/web/README.md)) and gets every question at
   once: free navigation, revisit and change answers, no wallet friction.
   Their identity is derived deterministically from
   `sha256(session_pda || roll_number)`, so the same roll number always
   reconstructs the same signer, on any device, with nothing stored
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
   looks up their own per-question breakdown and total score with their
   name and roll number. Further down, a "Class results" table lists every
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
   the chain — no need to know the session or roll number. Both the
   certificate and the class result sheet carry the creator's own brand
   name and logo where one is configured.

## Repo layout

```
programs/decexam/         Anchor program (Rust) — all on-chain logic
  src/instructions/       one file per instruction (15)
  src/state.rs            account definitions, size-bounding constants
  src/errors.rs           program error codes
  tests/                  litesvm-based integration tests

app/                      local surfpool validator launcher (`npm run validator`)
app/web/                  React + wallet-adapter browser app (see app/web/README.md)
  api/                    Vercel serverless functions — student accounts,
                          discovery/join-requests, teacher approval, blog,
                          storage, and the RPC relay (Postgres via Drizzle;
                          all additive to the on-chain flow)
  src/db/schema.ts        Drizzle schema for the above
  src/rpcConfig.ts        cluster, endpoint and commitment resolution
  src/rpcFailover.ts      transport-level RPC failover (see design notes)
```

## On-chain instructions

| Instruction | Signer | Purpose |
|---|---|---|
| `initialize_test_session` | authority | Create a session: signer set, threshold, schedule, content hash, answer-key commitment |
| `approve_unlock` | any configured signer | Cast one multi-sig approval |
| `unlock_session` | anyone (permissionless) | Opens the exam window once threshold + start time are both met |
| `reveal_content_key` | authority | Publish the question paper's decryption key, verified against its on-chain commitment, once unlocked |
| `register_student` | authority | Allot a unique roll number to a student — `(roll_number, name, fund_lamports)` |
| `self_register_student` | student (derived key) | Permissionless self-registration with the same uniqueness guarantees. Present in the program and IDL; the browser app does not currently call it |
| `remove_student` | authority | Remove a registration, freeing that roll number to be used again |
| `submit_answer` | student (derived key) | Upsert an answer for any question, any order, until locked |
| `submit_test` | student (derived key) | Lock a submission early |
| `end_test` | anyone (permissionless) | Close the session once the exam window has elapsed |
| `approve_reveal` | any configured signer | Cast one multi-sig approval to reveal the answer key — independent from `approve_unlock` |
| `reveal_answer_key` | authority | Publish the answer-key table, once threshold `approve_reveal` approvals are in, verified against the on-chain commitment |
| `score_submission` | anyone (permissionless) | Compare a submission against the revealed key and record the score |
| `issue_certificate` | authority | Issue a completion certificate for a scored candidate |
| `close_session` | authority | Reclaim the rent of a mistaken or abandoned session. Cleanup only — does **not** cascade to registrations, submissions or certificates that reference it |

Every instruction that changes a session's state also emits an on-chain
event (`SessionInitialized`, `SessionUnlocked`, `ContentKeyRevealed`,
`AnswerKeyRevealed`, `StudentRegistered`, `StudentRemoved`,
`CertificateIssued`, `SessionClosed`) — the creator-only **Audit log** page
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

### Tests

```bash
cargo test --tests        # on-chain: 47 tests (litesvm), all passing
cd app/web && npm test    # browser app: 82 tests, 77 passing
```

The five failing browser tests are deliberate and named `KNOWN BUG` — they
are property tests documenting pre-existing limitations of the shared CSV
parser (boundary whitespace, CR/LF handling), kept failing so the
limitation stays visible rather than being quietly encoded as expected
behaviour. Anything else failing is a real regression.

The Rust integration tests `include_bytes!` a prebuilt program binary, so
run `anchor build` before `cargo test` after changing the program —
otherwise the tests silently exercise the previous build.

### Configuration

The browser app runs against a local surfnet with no configuration. Two
groups of environment variables matter beyond that.

**Cluster and RPC** (build-time, `VITE_`-prefixed — these reach the public
bundle, so none of them may hold a secret):

| Variable | Purpose |
|---|---|
| `VITE_SOLANA_CLUSTER` | `localnet` \| `devnet` \| `mainnet` |
| `VITE_SOLANA_RPC_URL` | Primary RPC endpoint. Set to `/api/rpc` to route through this app's own relay rather than exposing a provider key |
| `VITE_SOLANA_FALLBACK_RPC_URL` | Second endpoint, used only when the primary refuses or hangs |
| `VITE_SOLANA_WS_URL` | WebSocket endpoint for subscriptions |
| `VITE_SOLANA_COMMITMENT` | `finalized` (default) or `confirmed` — see the commitment note below |

**Server-side** (never exposed to the browser), set on the Vercel project
`app/web` deploys to:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres, e.g. [Neon](https://neon.tech) — student accounts, join requests, listings, blog |
| `AUTH_JWT_SECRET` | Signs session tokens |
| `ID_ENCRYPTION_KEY` | Encrypts the ID number a student supplies **to their own DecExam account** at rest. Nothing on-chain uses it |
| `SOLANA_RPC_URL` | Upstream the `/api/rpc` relay forwards to; holds the provider key |
| `SOLANA_FALLBACK_RPC_URL` | The relay's second upstream |
| `SOLANA_COMMITMENT` | Commitment for server-side on-chain reads |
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
> `_crypto.ts`, `_solana.ts`, `_walletAuth.ts`) are shared modules, not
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
  calls `reveal_content_key` post-unlock, the same commit-reveal shape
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
  `TestSession` once reveal succeeds, so the results page can fetch the
  revealed key + salt + commitment and recompute the same hash
  client-side with the same `answerKeyCommitment()` helper the teacher's
  browser used to create it — no server, no trusted third party.

### No government ID on-chain

Earlier versions registered a student as name + CNIC (or equivalent
government ID), storing `sha256(normalized CNIC)` on-chain and using a
`CnicMarker` PDA to make a duplicate ID within a session an
`init`-constraint violation.

**That is gone — both the field and the marker account.** A registration
is now `(test_session, roll_number)` plus a display name, and the roll
number's own PDA seeding still makes duplicates impossible by
construction. The reasons:

- A hash is not anonymity. The space of valid national ID numbers is small
  and structured enough to enumerate, so `sha256(CNIC)` on a public,
  permanent ledger is a lookup table away from the ID itself.
- It bought one property — "the same person can't register twice under two
  roll numbers in one session" — at the cost of putting a nationally
  unique identifier for every candidate on-chain forever. Roll-number
  uniqueness, which the PDA already guarantees, covers the failure that
  actually matters operationally.
- A teacher checking physical ID at the exam hall was always the real
  control. The chain was duplicating it, not providing it.

An ID number is still collected by the optional self-service account
system, but it lives only in Postgres, encrypted at rest, and is never
hashed onto the chain.

### RPC access

The app talks to Solana through two layers that exist for different
reasons, both in `app/web/src/`.

- **`rpcConfig.ts` — where the endpoint comes from.** A `VITE_`-prefixed
  variable is compiled into the public bundle, so it can never hold a
  provider key. Setting `VITE_SOLANA_RPC_URL=/api/rpc` points the browser
  at this app's own relay (`api/rpc.ts`) instead; the relay holds the real
  provider URL and key in server-only environment variables and forwards
  to it. The relay allows a fixed list of read methods, rate-limits per
  IP, checks `Origin`, caps body size and batch length, and never echoes
  an upstream error that could leak the URL.
- **`rpcFailover.ts` — what happens when an endpoint stops serving.**
  Installed as web3.js's `ConnectionConfig.fetch`, so it covers every call
  the app makes including those inside Anchor and `confirmTransaction`.
  A 429/5xx or a network failure on the primary is retried on the fallback
  and returned as a success, which keeps web3.js out of its own
  five-attempt ~7.5s backoff. It also imposes a per-endpoint deadline:
  `fetch` has no default timeout, and an endpoint that accepts a request
  and never answers is neither a response nor a throw — that case used to
  hang a registration on one progress message indefinitely. After a
  failure, the next minute of traffic goes straight to the fallback, and
  the primary is probed again when that window expires, so traffic returns
  to the free endpoint without anyone intervening. WebSocket subscriptions
  are **not** covered — `wsEndpoint` is a single URL with no per-request
  hook — and stay on the primary.

### Commitment level

The app reads and writes at `finalized`, via one `COMMITMENT` constant in
`rpcConfig.ts`.

That used to be an expensive choice. Under Alpenglow — active on devnet —
`confirmed` and `finalized` collapse: measured on devnet, `getSlot` at
either level returns the identical slot, so the stronger guarantee is now
free. For an exam system a saved answer being *final* rather than merely
confirmed is worth having on its own merits, and Anza has said `confirmed`
will be deprecated in a later release.

**On a cluster where Alpenglow is not yet active, override it.** There
`finalized` still costs roughly 12.8 seconds, which would sit in front of
every answer a candidate saves — set `VITE_SOLANA_COMMITMENT=confirmed`
for that case. The type is `Finality`, which admits only `confirmed` and
`finalized`: `processed` is ruled out deliberately, since a
processed-but-dropped answer would look saved and not be.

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
  request still calls the program's real `register_student` instruction,
  so a self-service registration is indistinguishable on-chain from a
  teacher-entered one.
- **ID numbers are encrypted at rest and never reach the chain.** A
  student's ID is stored AES-256-GCM encrypted (`ID_ENCRYPTION_KEY`) and
  shown to a teacher only masked. It exists so a teacher can tell two
  students with the same name apart when approving, and for the physical
  check at the exam hall — it is not part of on-chain registration (see
  [No government ID on-chain](#no-government-id-on-chain)).
- **No separate registration-window setting.** Self-service registration
  is simply open until the test's own on-chain `start_time` — one fewer
  piece of config to keep in sync with the exam schedule itself, and one
  fewer place a test could accidentally look "open" after it's already
  begun.
- **Teacher-side approval reuses the exact same batching UI/UX as manual
  registration** (`BatchRegisterModal.tsx`) — pending requests are
  reviewed and approved in bulk, one wallet approval for the batch, not
  one per student.

### Beyond the exam flow

The app carries some surface that isn't part of the commit-reveal core and
can be ignored when reading the trust model: a public blog
(`api/blog/[action].ts`, `BlogIndex`/`BlogPostDetail`, with an editor for
authorized users), a pricing page, and an admin area (`AdminDashboard`,
`AdminUsers`, `AdminCreators`) for operating the hosted instance. None of
it is required to run an exam.
