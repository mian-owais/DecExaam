# decexam web

A browser UI for the DecExam contract (`evm/`, Avalanche) -- see the
[top-level README](../../README.md) for *why* this exists (replacing
centralized testing agencies like NTS/ETEA with something independently
auditable); this doc is the practical walkthrough. Teachers create tests
and run them against a local Hardhat node, or Avalanche Fuji, with an
ordinary browser wallet; students register with just a name and take the
test with a roll number and an exam code -- **no wallet at all**.

This is the EVM port of the app. The original Solana version is preserved
unchanged in [`app/web-solana-backup/`](../web-solana-backup/), and the
Solana program it ran against remains in `programs/` as the reference
implementation.

## Roles

- **Authority / signers** -- connect an injected browser wallet (Core,
  MetaMask, ...) via the connect button; the app asks it to switch to the
  configured chain. The page never holds a private key for these roles.
  Since only one wallet is connected in the tab at a time, every
  authority-side role is "whoever's currently connected" -- to test a
  multi-party approval for real, connect as one identity, act, disconnect,
  and reconnect as another between steps.

  On a local Hardhat node only, the connect button also offers a built-in
  **development wallet**: five of the node's own pre-funded accounts, switchable
  from the wallet menu, so the whole flow (including multi-party
  approvals) runs with no extension installed. It does not exist in a
  build pointed at any other network.
- **Students** -- no wallet, no popups, no private key to manage. A
  student's signing key is derived on the fly from the session id, their
  roll number and their **exam code** (`src/studentIdentity.ts`), so
  entering the same code reconstructs the exact same wallet on any device,
  with nothing stored client-side. The creator registers that wallet's
  address and, in the same transaction, sends it a small capped amount of
  AVAX to pay for the student's gas, so it signs silently. There is no
  rent on this chain and so nothing to refund; whatever gas money a
  student does not spend is swept back to the creator's address.

  **Security note**: the roll number and exam code are a student's *only*
  credentials -- there's no separate password. The roll number is public
  (it is on the roster and the result sheet); the exam code is the
  secret. Anyone who holds a student's exam code can act as that student
  (submit answers), so slips should be handed out the way exam
  credentials normally are.

  A student can *optionally* also have a DecExam account (email +
  password) to browse open tests and request to join one without waiting
  for a teacher to hand them a roll number first -- see step 2b below. That
  account is a separate, ordinary Postgres login used only for discovery
  and tracking request status; it is never the on-chain identity above,
  and once a request is approved the roll-number-derived identity is what
  actually takes the test.

## Usage

```bash
# terminal 1 -- from ../../evm, a local Hardhat node (chain id 31337); leave running
cd ../../evm
npm install
npm run node

# terminal 2 -- from ../../evm, deploy the contract
cd ../../evm
npm run deploy:local

# terminal 3 -- from here (app/web/)
npm install
npm run dev
```

Open the printed local URL (usually https://localhost:5173 -- the dev
server serves HTTPS with a locally-trusted certificate). If the network
indicator in the header shows unreachable, terminal 1 isn't ready yet or
isn't running.

`deploy:local` writes the contract's address and ABI into
`src/evm/generated/`, which is where the app reads them from. A local node
starts from an empty chain each time, so rerun it after restarting the
node.

No wallet extension is needed locally: choose the development wallet from
the connect button. To use a browser wallet against the local node
instead, connect it and approve the prompt to add/switch to the local
network (`http://127.0.0.1:8545`, chain id 31337). Students don't need any
of this.

### Configuration

Copy `.env.example` to `.env.local`. With nothing set, the app talks to
the local node.

| Variable | Purpose |
|---|---|
| `VITE_EVM_NETWORK` | `localhost` (default) or `fuji` (Avalanche Fuji testnet, chain id 43113) |
| `VITE_EVM_RPC_URL` | Optional RPC URL for that chain, replacing the public endpoint. Compiled into the public bundle, so it must not hold a provider key |
| `EVM_NETWORK` | Server-side (the `/api` functions): the chain the backend reads. Must match `VITE_EVM_NETWORK` |
| `EVM_RPC_URL` | Server-side, optional: the backend's RPC URL and the upstream of the `/api/rpc` relay |

`npm run dev` serves the app only: there are no `/api` functions behind
it. Against the local node the app works without them -- the connected
wallet is treated as an approved creator, exam codes are kept in this
browser, and question papers go to a file store on the dev server
(`/__storage/`). Student accounts, join requests, listings, roll labels
and creator branding need the deployed backend.

Deploying the contract to Fuji, and the remaining server variables, are
covered in [`evm/README.md`](../../evm/README.md) and the top-level
README.

## Flow

1. **Create test session** (`/create`, wallet required) -- build the test
   question by question: multiple choice or true/false. Optionally, the
   "Generate questions with AI" panel can suggest a batch of multiple-choice
   questions given a topic, difficulty, and count. Pick either of two free
   providers:

   - **OpenRouter** -- click "Connect OpenRouter" and approve on their
     site. This is OAuth PKCE, so there is no API key to paste and no
     client secret: the flow runs entirely in the browser and adds **zero
     serverless functions** (`app/web/api/` is pinned at the Vercel Hobby
     cap of 12). Free models are used, chosen from the few `:free` models
     that actually support structured output -- see `src/ai/openrouter.ts`
     for the list and the one-liner that refreshes it, since free models
     rotate out of the catalogue without notice. The free tier allows
     20 requests/minute and 50/day per account.
   - **Google Gemini** -- paste your own free key from
     [aistudio.google.com/apikey](https://aistudio.google.com/apikey).

   Either credential is stored only in your browser's `localStorage` and
   sent directly to the provider, never through any DecExam
   infrastructure, since there isn't any. If the provider you picked is
   rate limited, unauthorized, or down, the other one is tried
   automatically and the panel reports which answered; a reply that
   *arrived* but was unusable fails instead, because the quota is already
   spent and a second provider would usually fail the same way.
   Suggestions drop straight into the same question list below, fully
   editable -- review, edit, or delete any of them, same as a
   manually-authored question, before creating the session.

   A topic is optional if you attach a source PDF instead (up to 15MB,
   e.g. a textbook chapter or lecture notes), and questions are then
   grounded in what the document actually says rather than general
   knowledge about a topic name. No PDF-parsing library is needed
   client-side either way, but the two providers differ: Gemini reads the
   pages natively, including scans and diagrams, while OpenRouter's free
   `pdf-text` engine extracts the embedded text layer only -- a scanned
   PDF (photos of pages) yields nothing there, and the panel says so when
   you attach one.

   **Privacy.** OpenRouter's free models may be routed to providers that
   train on submitted prompts. The panel does not say so -- this is
   documented here rather than surfaced in the UI -- so for live exam
   material, opt out in
   [OpenRouter's privacy settings](https://openrouter.ai/settings/privacy)
   or use Gemini. Disconnecting in DecExam deletes the local copy of the
   key but does **not** revoke it -- do that at
   [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys).

   **Dev note.** The OAuth popup lands on `/auth/callback` at the dev
   server's own origin, which `vite-plugin-mkcert` serves over HTTPS
   (`crypto.subtle` needs a secure context). On a fresh LAN IP the popup
   may show a certificate interstitial before it can complete.

   Set the signer threshold, exam duration,
   and a salt. On submit, the question paper (no answers) is encrypted in
   the browser (AES-256-GCM) and only that ciphertext is uploaded to a
   local mock storage backend standing in for IPFS/Arweave -- the storage
   layer itself never sees plaintext. Only commitment hashes go on-chain:
   the plaintext paper's `sha256`, the decryption key's `sha256`, and the
   answer key's commitment -- your connected wallet becomes the authority.
2. **Register students** (`/session/:pda/register`, wallet required; the
   `:pda` in these routes is the session id, `0x` + 64 hex digits) --
   enter a name per student, with a roll number if you want to choose it;
   otherwise each gets the next available one. Registrations are recorded
   on-chain as an authority-controlled allow-list, and a roll number that
   is already taken is refused, so numbers are guaranteed unique. Nothing
   but the name, roll number and the student's exam-wallet address goes
   on-chain (see "No government ID on-chain" in the root README). A class
   is registered in batches of 30 per transaction, one wallet approval
   each, and the same transaction funds each student's exam wallet. Every
   student is issued an **exam code**; print the slips from
   `/session/:pda/slips` and hand them out however you'd normally hand
   out exam credentials. For bulk registration, click "Download name
   template (CSV)", fill it in offline in Excel/Sheets/etc. (one name per
   row, roll number optional), then upload it back -- the parsed rows
   load into the same entry list used for manual typing, so there's still
   a visual check before clicking Register.
   > **Or, students register themselves.** A student creates a DecExam
   > account (`/student/login` -> "Create one", a short form: name,
   > guardian name, country of residence, an ID number in whatever format
   > that country uses, email, password, institution -- mobile is optional
   > and that's the whole form, deliberately trimmed to just what's needed
   > to register on-chain). From `/join` (searchable list of every
   > currently open test) or their dashboard, they open a test and send a
   > join request. The teacher reviews incoming requests on that test's
   > *Registration requests* page (`/session/:pda/requests`) and
   > batch-approves them with the same one-wallet-approval batching as
   > manual entry above -- approval calls the real `registerStudents`
   > function, so there's no separate/weaker path for a self-registered
   > student. A student whose request is later approved doesn't need to
   > remember a roll number at all: logging back into their account takes
   > them straight into the test.
3. **Unlock** (dashboard, wallet required) -- *Approve unlock* as enough
   distinct connected wallets to hit the threshold, then *Unlock session*
   (enabled once the threshold is met and the scheduled start time has
   passed; permissionless, anyone can call it). This opens one shared exam
   window (`startTime .. startTime + duration`) for every student. Then
   click *Reveal question-paper key* (only available in the browser that
   ran step 1, verified on-chain against its commitment) -- students can't
   decrypt and read the paper until this happens.
4. **Take the test** (`/session/:pda/take`, no wallet) -- a student enters
   their roll number and exam code to begin. Every question is available immediately; they can jump
   between them freely, in any order, and change answers until they either
   click **Submit test** or the shared window closes -- whichever comes
   first locks their submission for good.
5. **Finish** (dashboard) -- once the window closes, *End test*
   (permissionless, time-gated), then enough distinct connected wallets
   click *Approve reveal* (a separate multi-sig threshold from unlock's --
   this is the single most sensitive action in the contract), then *Reveal
   answer key* (verified on-chain against the commitment from step 1, and
   only available in the browser that ran step 1 -- the plaintext key
   never touches the chain until reveal). *Finalize* then does the rest in
   as few wallet approvals as possible: reveal, open the results tree,
   score every student into it, and publish its root.
6. **Results** (`/session/:pda/results`, no wallet, works for anyone) --
   shows the answer-key commitment and, once revealed, recomputes it from
   the revealed key and salt in the browser and checks it against that
   commitment (a green "Verified" means the key really is what was
   committed before the exam started, with nothing swapped in between) --
   this part needs no roll number and is visible to anyone. Once the
   question-paper key is revealed, it similarly decrypts the paper and
   recomputes its `sha256` against the commitment from step 1. A student
   looks up their own result with just their roll number: a per-question
   correct/incorrect breakdown and total score. The class result sheet
   lists every registered student's score at once, again with no roll
   number needed -- read from the live roster while scoring is in
   progress, and, once results are published, rebuilt from the contract's
   `ResultLeafAppended` events and checked against the published root, so
   it keeps working after the candidate records are closed. The sheet can
   be printed, shared, or exported as a CSV file.
7. **Certificate** (`/session/:pda/certificate`, no wallet; `/verify` to
   check one without knowing its session) -- there is no "issue" step.
   Once results are published, each student's result is a leaf of the
   Merkle tree whose root the contract stores, and the certificate is the
   proof of that. The page verifies the proof in the browser and, as a
   second, separately-labelled check, has the contract verify it too
   (`verifyResult`). It's not a token or NFT, so it won't show up in a
   wallet's NFT tab. The "Download certificate" buttons (PNG or JPEG)
   draw the certificate with the session id and the candidate's address
   printed in full and a QR code of its verification link. The "Verify a
   certificate" panel reads that QR -- from an uploaded image or the
   camera -- takes only the session id and roll number out of it, and
   re-verifies the result against the chain from scratch, so a
   certificate can be checked from the image or a printout alone,
   independent of which session's page it's uploaded on.
8. **Audit log** (dashboard: *Audit log* tile, wallet required) -- every
   significant on-chain event the session has emitted (initialized,
   unlocked, keys revealed, students registered/removed, results scored
   and published, candidates and session closed), reconstructed straight
   from the contract's event log, newest first, downloadable as CSV. This
   is the contract's own record of what
   happened and when -- independent of the activity log drawer, which is
   only this browser's local UI history.

The dashboard polls the contract every few seconds via a read-only connection, so it
works even with no wallet connected -- and shows live status, approvals,
and the countdown on the exam window.
