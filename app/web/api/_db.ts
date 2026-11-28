import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "../src/db/schema.js";

/**
 * One HTTP-based connection per invocation (Neon's serverless driver talks
 * to Postgres over HTTP, not a persistent TCP pool) -- the standard shape
 * for Vercel Node functions, which are otherwise stateless between calls.
 * Requires DATABASE_URL (Vercel dashboard -> Storage -> connect a Neon
 * Postgres, or neon.tech directly) as a project env var.
 */
export function db() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    // LOCAL DEVELOPMENT ONLY: `vite dev` (devApi.ts) runs these handlers
    // against an in-process Postgres and leaves it here. Nothing sets this
    // global in a deployed function, where a missing DATABASE_URL still throws.
    const local = (globalThis as { __decexamLocalDb?: unknown }).__decexamLocalDb;
    if (local) return local as ReturnType<typeof drizzle<typeof schema>>;
    throw new Error("DATABASE_URL is not configured");
  }
  return drizzle(neon(url), { schema });
}
