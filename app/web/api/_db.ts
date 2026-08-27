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
  if (!url) throw new Error("DATABASE_URL is not configured");
  return drizzle(neon(url), { schema });
}
