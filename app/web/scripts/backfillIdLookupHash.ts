/**
 * One-off backfill: recompute `id_number_hash` after `idLookupHash`
 * changed construction.
 *
 * ## Why this exists
 *
 * `api/_crypto.ts`'s `idLookupHash` used to be
 * `sha256(process.env.ID_ENCRYPTION_KEY ?? "" + ":" + normalizedId)`.
 * Two problems: the `?? ""` meant an unset variable silently reduced it to
 * an unpeppered sha256 of a 13-digit national ID (~2^43, GPU-feasible, and
 * far less given CNIC prefixes are structured), and hashing a
 * concatenation is not a keyed MAC. It is now
 * `HMAC-SHA256(scrypt(secret, "decexam-id-lookup-pepper"), normalizedId)`
 * and throws when the secret is missing.
 *
 * That changes every digest. The column is only ever compared for
 * equality -- duplicate-signup rejection (`api/auth/[action].ts`) and the
 * teacher's search-by-ID (`api/tests/[pda]/requests.ts`) -- so stale rows
 * do not error. They silently stop matching: duplicate national IDs would
 * be accepted, and searching a student by ID would find nobody. A silent
 * failure is exactly why this has to be run rather than left to drift.
 *
 * Recomputation is possible because the plaintext is recoverable:
 * `id_number_encrypted` is AES-256-GCM under the same secret.
 *
 * ## Running it
 *
 * Dry run first (default -- reports, writes nothing):
 *
 *     DATABASE_URL=... ID_ENCRYPTION_KEY=... npx tsx scripts/backfillIdLookupHash.ts
 *
 * Then commit:
 *
 *     DATABASE_URL=... ID_ENCRYPTION_KEY=... npx tsx scripts/backfillIdLookupHash.ts --write
 *
 * Use the **unpooled** connection string. `ID_ENCRYPTION_KEY` must be the
 * same value production uses, or every row is re-hashed under a key that
 * decrypts nothing and the table is worse off than before -- the script
 * verifies decryption per row and aborts rather than writing garbage.
 */
import { neon } from "@neondatabase/serverless";
import { decryptId, idLookupHash } from "../api/_crypto.js";
import { normalizeId } from "../src/idFormat.js";
import { DATABASE_URL_HINT, loadLocalEnv, requireEnv, withRetry } from "./_env.js";

loadLocalEnv();

type Row = { id: string; id_number_encrypted: string | null; id_number_hash: string | null };

const WRITE = process.argv.includes("--write");

async function backfill(sql: ReturnType<typeof neon>, table: "students" | "creators") {
  // Identifiers cannot be parameterised, hence the literal union above --
  // `table` is never caller-controlled.
  // `sql.query(...)`, not `sql(...)`: the Neon driver reserves the bare
  // call for tagged-template use. Identifiers cannot be parameterised
  // anyway, hence the literal union on `table` above -- it is never
  // caller-controlled.
  // `sql.query(...)` returns the rows array directly in this driver
  // version -- not a `{ rows }` wrapper, which is what pg and most
  // Postgres clients hand back. Verified against the live database rather
  // than assumed.
  //
  // Bare call vs `sql.query`: the driver reserves `sql(...)` for
  // tagged-template use and throws on a plain string. Identifiers cannot
  // be parameterised anyway, hence the literal union on `table` above --
  // it is never caller-controlled.
  const rows = (await withRetry(`read ${table}`, () =>
    sql.query(`select id, id_number_encrypted, id_number_hash from ${table}`)
  )) as unknown as Row[];

  let skipped = 0;
  let unchanged = 0;
  const updates: { id: string; hash: string }[] = [];

  for (const row of rows) {
    if (!row.id_number_encrypted) {
      // Nullable on `creators`; nothing to recompute from.
      skipped++;
      continue;
    }
    let plaintext: string;
    try {
      plaintext = decryptId(row.id_number_encrypted);
    } catch (err) {
      throw new Error(
        `${table}.${row.id} failed to decrypt -- ID_ENCRYPTION_KEY is probably not the one ` +
          `this row was written with. Aborting without writing anything. (${String(err)})`
      );
    }
    const next = idLookupHash(normalizeId(plaintext));
    if (next === row.id_number_hash) unchanged++;
    else updates.push({ id: row.id, hash: next });
  }

  // A collision here means two accounts hold the same national ID, which
  // the unique index would have refused at signup -- so it can only come
  // from rows written while the pepper was silently empty AND distinct
  // under the old scheme. Report rather than fail a partial write.
  const seen = new Map<string, string[]>();
  for (const u of updates) {
    const ids = seen.get(u.hash) ?? [];
    ids.push(u.id);
    seen.set(u.hash, ids);
  }
  const collisions = [...seen.entries()].filter(([, ids]) => ids.length > 1);

  console.log(
    `${table.padEnd(9)} rows=${String(rows.length).padEnd(5)} ` +
      `to-update=${String(updates.length).padEnd(5)} unchanged=${String(unchanged).padEnd(5)} ` +
      `no-plaintext=${skipped}`
  );
  if (collisions.length > 0) {
    console.log(`  !! ${collisions.length} duplicate national ID(s) across rows:`);
    for (const [hash, ids] of collisions) console.log(`     ${hash.slice(0, 12)}… -> ${ids.join(", ")}`);
    console.log("     Resolve these by hand; the unique index will refuse the second write.");
    return { updated: 0, blocked: true };
  }

  if (!WRITE) return { updated: 0, blocked: false };

  let updated = 0;
  for (const u of updates) {
    await withRetry(`update ${table}.${u.id.slice(0, 8)}`, () =>
      sql.query(`update ${table} set id_number_hash = $1 where id = $2`, [u.hash, u.id])
    );
    updated++;
  }
  return { updated, blocked: false };
}

const sql = neon(requireEnv("DATABASE_URL", DATABASE_URL_HINT));
requireEnv(
  "ID_ENCRYPTION_KEY",
  "It must be the SAME value production uses, or every row is re-hashed under a key " +
    "that decrypts nothing. The script verifies decryption per row and aborts rather " +
    "than writing garbage, but the check only works with the right key."
);

console.log(WRITE ? "MODE: write\n" : "MODE: dry run (pass --write to commit)\n");

let blockedAny = false;
let updatedTotal = 0;
for (const table of ["students", "creators"] as const) {
  const { updated, blocked } = await backfill(sql, table);
  updatedTotal += updated;
  blockedAny = blockedAny || blocked;
}

console.log(`\n${WRITE ? `updated ${updatedTotal} row(s)` : "nothing written"}`);
if (blockedAny) {
  console.log("one or more tables were skipped due to duplicates -- see above");
  process.exit(1);
}
