import type { Program } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import type { Decexam } from "./idl/decexam";
import { decodeSubmission, SUBMISSION_SESSION_OFFSET, submissionMemcmp } from "./accountDecode";

/**
 * Instruction builders and reads for the v2 lifecycle, kept free of React
 * and of anything that reads `import.meta.env`.
 *
 * ## Why this is its own module
 *
 * The dashboard and `scripts/verifyLifecycle.ts` must exercise the
 * *same* account shapes. v2's instructions are fussier than v1's -- some
 * seeds are self-referential in the IDL so Anchor's resolver gives up on
 * them, `score_submission` carries event-CPI accounts, and `payer` is a
 * signer distinct from `authority` -- and a script that built its own
 * instructions would prove something other than what the UI sends. Sharing
 * the builders is what makes a green devnet run mean the page works.
 *
 * It cannot import solana.ts for the same reason studentKeypair.ts and
 * accountDecode.ts cannot: that module reaches rpcConfig.ts, which reads
 * `import.meta.env` and only runs under Vite. PDAs are therefore derived
 * from `program.programId` here.
 */

type P = Program<Decexam>;

const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};

export const rosterPdaOf = (program: P, session: PublicKey, roll: number) =>
  PublicKey.findProgramAddressSync([Buffer.from("roster"), session.toBuffer(), u32le(roll)], program.programId)[0];

export const submissionPdaOf = (program: P, session: PublicKey, candidate: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [Buffer.from("submission"), session.toBuffer(), candidate.toBuffer()],
    program.programId
  )[0];

export const resultsPdaOf = (program: P, session: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("results"), session.toBuffer()], program.programId)[0];

/* ------------------------------------------------------------------ */
/* Drafts: removing students and closing the session                   */
/* ------------------------------------------------------------------ */

/**
 * Removes one registration and its pre-created submission, refunding both
 * to `rentPayer`. Only valid while the session is still `Created`.
 *
 * `submission` is passed explicitly: its seed is `submission.candidate`,
 * which references the very account being resolved, so Anchor's resolution
 * quietly gives up.
 */
export const removeStudent = (
  program: P,
  args: { authority: PublicKey; rentPayer: PublicKey; session: PublicKey; rollNumber: number; candidate: PublicKey }
) =>
  program.methods
    .removeStudent(args.rollNumber)
    .accountsPartial({
      authority: args.authority,
      rentPayer: args.rentPayer,
      testSession: args.session,
      registration: rosterPdaOf(program, args.session, args.rollNumber),
      submission: submissionPdaOf(program, args.session, args.candidate),
    })
    .instruction();

/**
 * Discards an unused session, refunding `rentPayer`. The program refuses
 * unless the session is still `Created` with no registered students.
 * `authority` is passed explicitly: it carries a relation to `testSession`,
 * so Anchor would otherwise fetch the session account just to resolve it.
 */
export const closeSession = (
  program: P,
  args: { authority: PublicKey; rentPayer: PublicKey; session: PublicKey }
) =>
  program.methods
    .closeSession()
    .accountsPartial({ authority: args.authority, rentPayer: args.rentPayer, testSession: args.session })
    .instruction();

/* ------------------------------------------------------------------ */
/* Unlock                                                              */
/* ------------------------------------------------------------------ */

export const approveUnlock = (program: P, session: PublicKey, signer: PublicKey) =>
  program.methods.approveUnlock().accounts({ testSession: session, signer }).instruction();

export const unlockSession = (program: P, session: PublicKey) =>
  program.methods.unlockSession().accounts({ testSession: session }).instruction();

export const revealContentKey = (program: P, session: PublicKey, authority: PublicKey, key: Uint8Array) =>
  program.methods
    .revealContentKey(Array.from(key))
    // accountsPartial, not accounts: `authority` carries a relation to
    // `testSession`, so Anchor treats it as resolvable and refuses it here
    // -- and resolving it means fetching the session account, one extra
    // RPC per call for a value the caller already has.
    .accountsPartial({ testSession: session, authority })
    .instruction();

/* ------------------------------------------------------------------ */
/* End and reveal                                                      */
/* ------------------------------------------------------------------ */

export const endTest = (program: P, session: PublicKey) =>
  program.methods.endTest().accounts({ testSession: session }).instruction();

/**
 * Only valid once the session is `Ended` -- the program refuses an earlier
 * approval, so a quorum cannot be banked in advance and the key published
 * the instant the window shut. Within one transaction that is still
 * satisfiable: `end_test` then this, in order, which is guaranteed
 * inside a single transaction in a way it is not across several.
 */
export const approveReveal = (program: P, session: PublicKey, signer: PublicKey) =>
  program.methods.approveReveal().accounts({ testSession: session, signer }).instruction();

/**
 * The whole key in one instruction: v2's flat `Vec<u8>` makes it
 * `37 + question_count` bytes, so the chunking v1 needed is gone.
 */
export const revealAnswerKey = (
  program: P,
  session: PublicKey,
  authority: PublicKey,
  key: Uint8Array,
  salt: Uint8Array
) =>
  program.methods
    .revealAnswerKey(0, Buffer.from(key), Array.from(salt))
    .accountsPartial({ testSession: session, authority })
    .instruction();

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

/**
 * `payer` must be a signer AND equal the session's recorded `rent_payer`.
 * On a sponsored test that is the relayer, which the creator's wallet
 * cannot sign for -- an operational constraint, not a code detail.
 */
export const openResults = (program: P, session: PublicKey, payer: PublicKey) =>
  program.methods
    .openResults()
    .accountsPartial({
      payer,
      testSession: session,
      accumulator: resultsPdaOf(program, session),
      systemProgram: SystemProgram.programId,
    })
    .instruction();

/**
 * `registration` is passed explicitly. Anchor *can* resolve it from the
 * submission's roll number, but only by fetching the submission account
 * first -- one wasted RPC per candidate, 150 on a class of 150 -- and the
 * caller already has the roll number in hand.
 */
export const scoreSubmission = (program: P, session: PublicKey, submission: PublicKey, rollNumber: number) =>
  program.methods
    .scoreSubmission()
    .accountsPartial({
      testSession: session,
      submission,
      registration: rosterPdaOf(program, session, rollNumber),
      accumulator: resultsPdaOf(program, session),
    })
    .instruction();

/**
 * Reclaims one student's registration and submission once results are
 * published and the dispute window is over. Permissionless: the refund goes
 * to whoever the submission says paid, which is resolved here only to pass
 * the matching account -- the program checks it and refuses anything else.
 */
export const closeCandidate = (
  program: P,
  args: {
    cranker: PublicKey;
    session: PublicKey;
    authority: PublicKey;
    rentPayer: PublicKey;
    rollNumber: number;
    candidate: PublicKey;
    rentPayerKind: SubmissionRow["rentPayerKind"];
  }
) =>
  program.methods
    .closeCandidate(args.rollNumber)
    .accountsPartial({
      cranker: args.cranker,
      rentPayer:
        args.rentPayerKind === "sponsor"
          ? args.rentPayer
          : args.rentPayerKind === "candidate"
            ? args.candidate
            : args.authority,
      testSession: args.session,
      registration: rosterPdaOf(program, args.session, args.rollNumber),
      submission: submissionPdaOf(program, args.session, args.candidate),
    })
    .instruction();

export const publishResults = (program: P, session: PublicKey, rentPayer: PublicKey) =>
  program.methods
    .publishResults()
    .accountsPartial({
      rentPayer,
      testSession: session,
      accumulator: resultsPdaOf(program, session),
    })
    .instruction();

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export type SubmissionRow = {
  pubkey: PublicKey;
  /** The session this submission belongs to -- needed when listing across several. */
  testSession: PublicKey;
  candidate: PublicKey;
  rollNumber: number;
  scored: boolean;
  locked: boolean;
  score: number;
  /**
   * Whether the student actually did anything: locked their paper, or
   * answered at least one question.
   *
   * Not the same as the account existing. `register_student` creates
   * every student's submission up front, so in v2 *every* registered
   * student has one -- including a no-show. Treating existence as
   * "submitted" (as v1 effectively could, since its submissions were
   * created lazily on the first answer) would report every absent student
   * as in progress.
   */
  attempted: boolean;
  /** Who paid this submission's rent, and so who `close_candidate` refunds. */
  rentPayerKind: "authority" | "sponsor" | "candidate";
};

/**
 * Every v2 submission for a session, read straight off the chain.
 *
 * This is the roll -> pubkey map the v2 layout exists to provide. A v1
 * submission carries no roll number and a v1 registration stores no
 * pubkey, so the only way to enumerate a roster's submissions was to
 * re-derive every keypair from `(session, roll)` -- which is precisely the
 * property that made impersonation possible, and which stops working the
 * moment a secret is mixed into the derivation. A v2 submission records
 * both `candidate` and `roll_number`, so no derivation, and no secret, is
 * needed to find them.
 *
 * `test_session` sits at offset 41: an 8-byte discriminator, then
 * `layout_version` (1) and `candidate` (32). It is filtered server-side so
 * the RPC returns only this session's accounts rather than every
 * submission the program has ever held.
 */
export async function listSubmissions(
  connection: Connection,
  /**
   * Which session. `null` lists every v2 submission the program holds, for
   * callers that aggregate across sessions (the creator's home): ONE scan
   * and group client-side, rather than one scan per session.
   */
  session: PublicKey | null,
  programId: PublicKey
) {
  const disc = submissionMemcmp();
  const accounts = await connection.getProgramAccounts(programId, {
    filters: [
      { memcmp: { offset: disc.offset, bytes: disc.bytes as string } },
      ...(session
        ? [{ memcmp: { offset: SUBMISSION_SESSION_OFFSET, bytes: session.toBase58() } }]
        : []),
    ],
  });

  const rows: SubmissionRow[] = [];
  for (const { pubkey, account } of accounts) {
    const d = decodeSubmission(account.data);
    if (!d) continue;
    rows.push({
      pubkey,
      testSession: d.testSession as PublicKey,
      candidate: d.candidate as PublicKey,
      rollNumber: d.rollNumber as number,
      rentPayerKind: (Object.keys((d.rentPayerKind as object) ?? {})[0] ?? "authority") as SubmissionRow["rentPayerKind"],
      scored: d.scored as boolean,
      locked: d.locked as boolean,
      score: d.score as number,
      // 0xFF is `UNANSWERED`; anything else is a recorded answer.
      attempted: (d.locked as boolean) || (d.answers as number[]).some((a) => a !== 0xff),
    });
  }
  return rows.sort((a, b) => a.rollNumber - b.rollNumber);
}

/** How many accumulator leaves have been appended so far, or null if it does not exist. */
export async function accumulatorCount(connection: Connection, program: P, session: PublicKey) {
  const info = await connection.getAccountInfo(resultsPdaOf(program, session));
  if (!info) return null;
  // discriminator (8) + layout_version (1) + test_session (32) = 41, then u16 `count`.
  return info.data.readUInt16LE(41);
}

export type { TransactionInstruction };
