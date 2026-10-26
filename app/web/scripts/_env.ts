import { setDefaultResultOrder } from "node:dns";
import { setDefaultAutoSelectFamily } from "node:net";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

/**
 * Loads `.env.local` so the DB scripts can be run without pasting a
 * connection string into the shell every time.
 *
 * Why read the file rather than require an inline env var: a Postgres URL
 * contains the password, and an inline `DATABASE_URL=postgres://user:pw@…`
 * lands in shell history in plain text. `.env.local` is already gitignored
 * (`app/web/.gitignore` has `.env*`) and is where Vercel's own CLI writes
 * these, so it is the place they belong.
 *
 * Existing environment always wins -- `process.loadEnvFile` does not
 * overwrite already-set variables -- so CI, or a one-off override for a
 * different database, keeps working without touching the file.
 */
/**
 * Forces IPv4 for outbound connections from these scripts.
 *
 * Neon's endpoints publish both A and AAAA records. On a machine with no
 * default IPv6 route -- this one -- `fetch` to them fails after ~20s with
 * an `AggregateError` containing `ENETUNREACH` for every `2600:…` address
 * and, confusingly, `ETIMEDOUT` for the IPv4 ones too. It reads as a dead
 * database. It is not: `curl -4` to the same host completes a TLS
 * handshake in under two seconds, and `fetch` to other hosts works fine.
 *
 * The cause is undici's Happy Eyeballs. It races the two families, and
 * when the IPv6 attempts fail instantly the IPv4 attempts get abandoned
 * with them. **Both** settings below are required -- ordering DNS alone
 * does not help, because the race is at the connection layer rather than
 * the resolver:
 *
 *  - `setDefaultResultOrder("ipv4first")` puts the usable addresses first.
 *  - `setDefaultAutoSelectFamily(false)` stops the race, so the first
 *    address is simply used.
 *
 * Set here once for every DB script rather than left for whoever hits it
 * next, because the symptom points at the wrong thing entirely. Harmless
 * where IPv6 works: it picks a family rather than disabling anything.
 */
function preferIpv4(): void {
  try {
    setDefaultResultOrder("ipv4first");
    setDefaultAutoSelectFamily(false);
  } catch {
    // Older Node without these settings -- connections behave as before.
  }
}

/**
 * Raises the HTTP connect timeout above what this link actually needs.
 *
 * Measured against Neon's API host from here: six consecutive connections
 * took 2.6s, 8.1s, 5.5s, 3.6s, 2.6s and 2.9s. Undici's default
 * `connectTimeout` is 10s, so the slow tail sits right against the limit
 * and an occasional attempt loses the race -- which is exactly how the
 * backfill failed once while the identical dry run had just succeeded.
 * The link is slow and variable, not broken.
 *
 * Best-effort on purpose. `undici` is only reachable here as a transitive
 * dependency, so it can disappear on any dependency bump (qrCode.ts has
 * the same note about `qrcode`). `withRetry` below is what correctness
 * actually rests on; this just makes the retry rarely necessary.
 */
function raiseConnectTimeout(): void {
  try {
    // `createRequire`, not a bare `require`: this package is
    // `"type": "module"`, where `require` does not exist. The first
    // version of this function used the bare form, threw a ReferenceError
    // on every call, and its own catch swallowed it -- so the 30s timeout
    // was documented, reported as in place, and never applied. Only
    // `withRetry` below was doing any work. A swallowed error is why that
    // went unnoticed; `connectTimeoutRaised()` exists so it can be checked.
    const requireFromHere = createRequire(import.meta.url);
    const { Agent, setGlobalDispatcher } = requireFromHere("undici") as typeof import("undici");
    setGlobalDispatcher(new Agent({ connect: { timeout: 30_000 } }));
    raised = true;
  } catch {
    // Not resolvable -- the default 10s applies and withRetry covers it.
  }
}

let raised = false;

/** Whether the raised connect timeout is actually in force. For tests and diagnostics. */
export function connectTimeoutRaised(): boolean {
  return raised;
}

/**
 * Retries a database call past a transient connection failure.
 *
 * Safe for the writes here as well as the reads: every statement these
 * scripts issue is idempotent by construction -- the DDL is
 * `IF NOT EXISTS`, and the backfill sets a column to a value computed
 * purely from other columns in the same row. Re-running one cannot
 * compound.
 *
 * Only connection-level failures are retried. A SQL error (bad column, a
 * unique-index conflict) is deterministic and will fail identically every
 * time, so retrying it hides a real problem behind a delay.
 */
export async function withRetry<T>(what: string, fn: () => Promise<T>, attempts = 4): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      // Walks the whole `cause` chain, not just the top message. undici wraps
      // the real reason: a dropped connection surfaces as
      // `TypeError: fetch failed` with `SocketError: other side closed` three
      // levels down, and matching only the outer text is what let such a
      // failure look unclassifiable.
      const chain: string[] = [];
      for (let e: unknown = err, depth = 0; e && depth < 6; depth++) {
        if (e instanceof Error) {
          chain.push(e.message, (e as { code?: string }).code ?? "");
          const wrapped = e as { sourceError?: unknown; cause?: unknown };
          if (wrapped.sourceError) chain.push(String(wrapped.sourceError));
          e = wrapped.cause;
        } else {
          chain.push(String(e));
          break;
        }
      }
      const message = chain.join(" ");
      const transient =
        /fetch failed|ETIMEDOUT|ECONNRESET|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|other side closed|socket hang up/i.test(
          message
        );
      if (!transient || attempt === attempts) break;
      const waitMs = 500 * 2 ** (attempt - 1);
      console.log(`  ${what}: connection failed (attempt ${attempt}/${attempts}), retrying in ${waitMs}ms`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw lastError;
}

export function loadLocalEnv(): void {
  preferIpv4();
  raiseConnectTimeout();
  const path = resolve(process.cwd(), ".env.local");
  if (!existsSync(path)) return;
  try {
    process.loadEnvFile(path);
  } catch {
    // A malformed file should not be fatal: the caller's own require()
    // below gives a clearer error than a parse failure here would.
  }
}

/**
 * Reads a required variable, failing with the specific thing to do about
 * it rather than a bare name.
 */
export function requireEnv(name: string, hint: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set.\n\n` +
        `  Add it to app/web/.env.local (gitignored), then re-run:\n` +
        `    ${name}=...\n\n` +
        `  ${hint}`
    );
  }
  return value;
}

/** The hint repeated by every script that talks to Postgres. */
export const DATABASE_URL_HINT =
  "Use the UNPOOLED connection string (Neon dashboard -> Connection Details -> " +
  "uncheck 'Pooled connection'). The pooled one silently misbehaves for DDL here, " +
  "which is also why `drizzle-kit push` is not used in this project.";
