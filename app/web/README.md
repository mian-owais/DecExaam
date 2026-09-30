# decexam web

A browser UI for the `decexam` program -- see the [top-level README](../../README.md)
for *why* this exists (replacing centralized testing agencies like NTS/ETEA
with something independently auditable); this doc is the practical
walkthrough. Teachers create rich, multi-type tests and run them against a
local [surfpool](https://surfpool.run) surfnet with a real Solana wallet;
students register with just a name and take the test with a roll number --
**no wallet at all**.

## Roles

- **Authority / signers** -- connect any Wallet-Standard extension
  (Phantom, Solflare, Backpack, ...) via the connect button. The page never
  holds a private key for these roles. Since only one wallet is connected
  in the tab at a time, every authority-side role is "whoever's currently
  connected" -- to test a multi-party approval for real, connect as one
  identity, act, disconnect, and reconnect as another between steps.
- **Students** -- no wallet, no popups, no private key to manage. A
  student's identity is deterministically derived on the fly from
  `sha256(session_pda || roll_number)`, so entering the same roll number
  reconstructs the exact same identity on any device, with nothing stored
  client-side. It's auto-airdropped on localnet/devnet and signs silently.
  A real mainnet deployment would need a fee-payer/relayer service to fund
  these instead of a direct airdrop -- out of scope here.

  **Security note**: the roll number is a student's *only* credential --
  there's no separate password. Anyone who knows or guesses a registered
  roll number can act as that student (submit answers, view their result).
  That's an accepted tradeoff for a classroom testing tool; a higher-stakes
  deployment would want a second secret (e.g. a PIN issued at registration)
  mixed into the derivation too.

  A student can *optionally* also have a DecExam account (email +
  password) to browse open tests and request to join one without waiting
  for a teacher to hand them a roll number first -- see step 2b below. That
  account is a separate, ordinary Postgres login used only for discovery
  and tracking request status; it is never the on-chain identity above,
  and once a request is approved the roll-number-derived identity is what
  actually takes the test.

## Usage

```bash
# terminal 1 -- from ../ (the app/ directory), leave running
cd ..
npm run validator

# terminal 2 -- from here (app/web/)
npm install
npm run dev
```

Open the printed local URL (usually http://localhost:5173). If it says
`validator: unreachable` in the header, terminal 1 isn't ready yet or isn't
running.

Your wallet extension also needs to be pointed at the local surfnet
(`http://127.0.0.1:8899`) instead of Mainnet/Devnet -- add it as a custom
RPC in the extension's network settings (Phantom: Settings > Developer
Settings; Solflare has an equivalent). Without this it'll fail with
"account not found" style errors. Students don't need this at all.

surfpool also serves a Studio dashboard (a block explorer / account
inspector for the local surfnet) at http://localhost:18488 by default --
`npm run validator` disables it (`--no-studio`) for a quieter startup; drop
that flag from the script if you want it.

## Flow

1. **Create test session** (`/create`, wallet required) -- build the test
   question by question: multiple choice, true/false, fill-in-the-blank
   (accepts several spelled variants), or matching. Optionally, the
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
2. **Register students** (`/session/:pda/register`, wallet required) --
   enter a name and CNIC (or equivalent government ID) per student; each
   gets the next available roll number, recorded on-chain as an
   authority-controlled allow-list (a duplicate roll number simply fails to
   register, so numbers are guaranteed unique). The CNIC itself never
   touches the chain -- only `sha256(normalized CNIC)` does, and a second
   registration under the same ID for this session is rejected the same
   way a duplicate roll number is (see the design note in the root
   README). The plaintext ID is saved only in this browser's local storage
   (`cnicStore.ts`), for your own physical ID check at exam time -- a
   different browser has no way to recover it. Share each student's roll
   number with them however you'd normally hand out exam credentials. For
   bulk registration, click "Download name template (CSV)" (now a
   Name+CNIC template), fill it in offline in Excel/Sheets/etc., then
   upload it back -- the parsed rows load into the same entry list used
   for manual typing (incomplete or over-length rows are skipped with a
   warning rather than silently dropped/truncated, and an obvious
   duplicate CNIC *within* the upload is caught before it wastes a
   transaction), so there's still a visual check before clicking Register.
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
   > manual entry above -- approval calls the real `register_student`
   > instruction, so there's no separate/weaker path for a self-registered
   > student. A student whose request is later approved doesn't need to
   > remember a roll number at all: logging back into their account takes
   > them straight into the test.
3. **Unlock** (dashboard, wallet required) -- *Approve unlock* as enough
   distinct connected wallets to hit the threshold, then *Unlock session*
   (enabled once the threshold is met and the scheduled start time has
   passed; permissionless, anyone can call it). This opens one shared exam
   window (`start_time .. start_time + duration`) for every student. Then
   click *Reveal question-paper key* (only available in the browser that
   ran step 1, verified on-chain against its commitment) -- students can't
   decrypt and read the paper until this happens.
4. **Take the test** (`/session/:pda/take`, no wallet) -- a student enters
   their roll number to begin (or opens a link with `?roll=N` already
   filled in). Every question is available immediately; they can jump
   between them freely, in any order, and change answers until they either
   click **Submit test** or the shared window closes -- whichever comes
   first locks their submission for good.
5. **Finish** (dashboard) -- once the window closes, *End test*
   (permissionless, time-gated), then enough distinct connected wallets
   click *Approve reveal* (a separate multi-sig threshold from unlock's --
   this is the single most sensitive action in the program), then *Reveal
   answer key* (verified on-chain against the commitment from step 1, and
   only available in the browser that ran step 1 -- the plaintext key
   never touches the chain until reveal), then *Score submission* for any
   candidate pubkey. All of this is also available bundled into one
   *Finalize* click, batched into as few wallet approvals as possible.
6. **Results** (`/session/:pda/results`, no wallet, works for anyone) --
   shows the answer-key commitment and, once revealed, recomputes
   `sha256(revealed key || salt)` in the browser and checks it against
   that commitment (a green "Verified" means the key really is what was
   committed before the exam started, with nothing swapped in between) --
   this part needs no roll number and is visible to anyone. Once the
   question-paper key is revealed, it similarly decrypts the paper and
   recomputes its `sha256` against the commitment from step 1. Below it, a
   student looks up their own result with just their roll number: a
   per-question correct/incorrect breakdown and total score. Further down,
   a "Class results" table lists every registered student's score at
   once, again with no roll number needed -- fetched by batch-reading each
   registered student's `CandidateSubmission` account (derived the same
   way every other page derives student identities). A "Download results
   (CSV)" button exports the whole table as one file.
7. **Certificate** (dashboard: *Issue certificates*, batched like scoring;
   student view: `/session/:pda/certificate`, no wallet) -- once a student
   is scored, the authority can issue a completion certificate. It's a
   lightweight on-chain record (score, question count, timestamp) -- not
   an SPL token or NFT, so it won't show up in a wallet's NFT tab, but
   it's free of Metaplex/mint complexity and anyone can verify it by
   fetching the account directly. The "Download certificate" buttons (PNG
   or JPEG) embed the certificate's on-chain address directly in the image
   file -- a standard PNG `tEXt` chunk or JPEG COM segment respectively, no
   image library needed for either -- the "Verify a certificate" uploader
   on the same page accepts both formats, reads the address back out, re-fetches
   the account from the chain, and re-derives the student's roll number
   from the roster, so a certificate can be verified from the image alone,
   independent of which session's page it's uploaded on.
8. **Audit log** (dashboard: *Audit log* tile, wallet required) -- every
   significant on-chain event the session has emitted (initialized,
   unlocked, keys revealed, students registered/removed, certificates
   issued, closed), reconstructed straight from transaction logs, newest
   first, downloadable as CSV. This is the program's own record of what
   happened and when -- independent of the activity log drawer, which is
   only this browser's local UI history.

The dashboard polls the program every 2s via a read-only connection, so it
works even with no wallet connected -- and shows live status, approvals,
and the countdown on the exam window.
