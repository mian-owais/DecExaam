-- Single-use Sign-In-with-Solana challenges (api/_walletAuth.ts).
--
-- Closes a replay window: verifyWalletSignature accepted any signature
-- whose embedded timestamp was within five minutes, so a captured payload
-- minted a teacher session for the rest of that window -- and a teacher
-- session authorises the endpoint that decrypts student national ID
-- numbers (api/tests/[pda]/requests.ts).
--
-- The UNIQUE index is the enforcement, not a convenience: a replay becomes
-- an insert conflict, so two concurrent requests presenting the same
-- signature cannot both be told they are first. A read-then-write check
-- would have had that race, and on serverless the two requests are likely
-- in separate instances with no shared memory to arbitrate.
--
-- IF NOT EXISTS throughout so this is safe to re-run. Apply with the
-- UNPOOLED connection string via scripts/applySql.ts -- `drizzle-kit push`
-- silently no-ops on this project.

CREATE TABLE IF NOT EXISTS "used_wallet_challenges" (
	"wallet" text NOT NULL,
	"timestamp_ms" bigint NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "used_wallet_challenges_idx"
	ON "used_wallet_challenges" USING btree ("wallet","timestamp_ms");

-- Serves the age-based prune sweep (pruneExpiredWalletChallenges).
CREATE INDEX IF NOT EXISTS "used_wallet_challenges_used_at_idx"
	ON "used_wallet_challenges" USING btree ("used_at");
