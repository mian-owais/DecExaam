/**
 * LOCAL DEVELOPMENT ONLY: the `/api/*` backend, served by `vite dev`.
 *
 * In production the files under `api/` are Vercel Functions in front of a
 * Neon Postgres. Neither exists under `vite dev`, so every account
 * feature (student sign-up, join requests, exam codes, test listings)
 * answered 404. This plugin runs those same handler files, unmodified,
 * inside the dev server:
 *
 *   - routing follows the file names the way Vercel does
 *     (`api/auth/[action].ts` serves `/api/auth/<anything>`; files that
 *     start with `_` are helpers, not routes);
 *   - the database is PGlite, a Postgres compiled to WebAssembly that runs
 *     in this process and keeps its files in `.local-db/`. Its tables are
 *     created from src/db/schema.ts, the same definition production uses;
 *   - the three server secrets get fixed development values when unset.
 *
 * It runs for either network the app can target (local Hardhat or Fuji),
 * with a separate database for each, and it is a `configureServer` hook, which `vite build` never
 * runs: nothing here reaches a deployed bundle.
 *
 * Two deliberate differences from production, both confined to this file:
 *
 *   1. A wallet that signs in is made an approved creator on the
 *      "extended" tier. Production needs an admin to approve a submitted
 *      profile; a fresh local database has no admin.
 *   2. The database is tied to the chain it was filled against. A Hardhat
 *      node forgets everything when restarted, so rows naming its tests
 *      would point at nothing; when the chain is found to be a different
 *      one, the database is wiped.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { register } from "tsx/esm/api";
import type { Plugin, ViteDevServer } from "vite";

const ROOT = dirname(fileURLToPath(import.meta.url));
const API_DIR = join(ROOT, "api");
const DB_ROOT = join(ROOT, ".local-db");
const LOCAL_RPC = "http://127.0.0.1:8545";

type Route = { file: string; name: string; segments: string[]; dynamic: number };

/** Every route file under api/, most specific (fewest `[param]` segments) first. */
function scanRoutes(dir = API_DIR, prefix: string[] = []): Route[] {
  const routes: Route[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      routes.push(...scanRoutes(path, [...prefix, entry]));
    } else if (entry.endsWith(".ts") && !entry.startsWith("_")) {
      const segments = [...prefix, entry.slice(0, -3)];
      routes.push({
        file: path,
        name: `/api/${segments.join("/")}`,
        segments,
        dynamic: segments.filter((s) => s.startsWith("[")).length,
      });
    }
  }
  return routes.sort((a, b) => a.dynamic - b.dynamic);
}

function matchRoute(routes: Route[], parts: string[]): { route: Route; params: Record<string, string> } | null {
  for (const route of routes) {
    if (route.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const ok = route.segments.every((seg, i) => {
      if (seg.startsWith("[") && seg.endsWith("]")) {
        params[seg.slice(1, -1)] = decodeURIComponent(parts[i]);
        return true;
      }
      return seg === parts[i];
    });
    if (ok) return { route, params };
  }
  return null;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** The parts of Vercel's response helpers the handlers use. */
function vercelResponse(res: ServerResponse) {
  const out = res as ServerResponse & {
    status(code: number): typeof out;
    json(body: unknown): typeof out;
    send(body: unknown): typeof out;
    redirect(statusOrUrl: number | string, url?: string): typeof out;
  };
  out.status = (code) => {
    out.statusCode = code;
    return out;
  };
  out.json = (body) => {
    if (!out.hasHeader("Content-Type")) out.setHeader("Content-Type", "application/json; charset=utf-8");
    out.end(JSON.stringify(body));
    return out;
  };
  out.send = (body) => {
    if (body === undefined || body === null) out.end();
    else if (Buffer.isBuffer(body) || typeof body === "string") out.end(body);
    else out.json(body);
    return out;
  };
  out.redirect = (statusOrUrl, url) => {
    out.statusCode = typeof statusOrUrl === "number" ? statusOrUrl : 307;
    out.setHeader("Location", typeof statusOrUrl === "number" ? (url ?? "/") : statusOrUrl);
    out.end();
    return out;
  };
  return out;
}

/** Identifies the running chain: a Hardhat node's first mined block differs on every start. */
async function chainFingerprint(): Promise<string | null> {
  try {
    const res = await fetch(LOCAL_RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["0x1", false] }),
      signal: AbortSignal.timeout(3000),
    });
    const body = (await res.json()) as { result?: { hash?: string } | null };
    return body.result?.hash ?? "no-blocks-yet";
  } catch {
    // Node not running. Nothing can be concluded, so nothing is wiped.
    return null;
  }
}

type LocalDb = { execute(query: unknown): Promise<unknown>; batch?: unknown };

/**
 * The handlers are loaded by Node itself (through tsx, for the
 * TypeScript), not through Vite's module pipeline: this app's browser
 * polyfill plugin rewrites `node:crypto` to a browser shim, and server
 * code run through it breaks. One consequence: a change to a file under
 * api/ needs a dev-server restart to take effect.
 */
type Loader = (file: string) => Promise<Record<string, unknown>>;

async function openDatabase(server: ViteDevServer, load: Loader, network: string): Promise<LocalDb> {
  // One database per network, so Fuji rows never mix with local-chain rows.
  const DB_DIR = join(DB_ROOT, network);
  const CHAIN_MARK = join(DB_DIR, "chain.txt");
  // Only a local node is ever restarted from scratch; Fuji keeps its state.
  const chain = network === "localhost" ? await chainFingerprint() : null;
  const previous = existsSync(CHAIN_MARK) ? readFileSync(CHAIN_MARK, "utf8").trim() : null;
  if (chain && previous && chain !== previous) {
    server.config.logger.info("[local api] the local chain was restarted: clearing .local-db to match", { timestamp: true });
    rmSync(DB_DIR, { recursive: true, force: true });
  }
  mkdirSync(DB_DIR, { recursive: true });
  if (chain) writeFileSync(CHAIN_MARK, chain);

  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await load(join(ROOT, "src", "db", "schema.ts"));
  const client = new PGlite(join(DB_DIR, "pg"));
  const database = drizzle(client, { schema }) as unknown as LocalDb & Record<string, unknown>;

  // drizzle-kit is CommonJS-only; create or update the tables from the schema.
  const { pushSchema } = createRequire(import.meta.url)("drizzle-kit/api") as {
    pushSchema(schema: unknown, db: unknown): Promise<{ apply(): Promise<void> }>;
  };
  const tables = Object.fromEntries(Object.entries(schema).filter(([, v]) => typeof v === "object" && v !== null));
  await (await pushSchema(tables, database)).apply();

  // Neon's driver has `batch()`: several statements in one transaction.
  // Here they run one after another, which is enough for one developer.
  database.batch = async (queries: PromiseLike<unknown>[]) => {
    const results: unknown[] = [];
    for (const q of queries) results.push(await q);
    return results;
  };
  return database;
}

export function localApiPlugin(enabled: boolean, network: "localhost" | "fuji" = "localhost"): Plugin {
  return {
    name: "decexam-local-api",
    apply: "serve",
    configureServer(server) {
      if (!enabled) return;

      process.env.AUTH_JWT_SECRET ??= "local-development-only-jwt-secret";
      process.env.ID_ENCRYPTION_KEY ??= "local-development-only-id-key";
      process.env.EXAM_CODE_ENCRYPTION_KEY ??= "local-development-only-exam-code-key";
      process.env.EVM_NETWORK ??= network;

      const routes = scanRoutes();
      const scoped = register({ namespace: "decexam-local-api" });
      const load: Loader = (file) => scoped.import(pathToFileURL(file).href, import.meta.url);
      let opening: Promise<LocalDb> | null = null;
      const database = () => {
        opening ??= openDatabase(server, load, network).then((db) => {
          (globalThis as { __decexamLocalDb?: unknown }).__decexamLocalDb = db;
          return db;
        });
        // A failed start (say, a locked data directory) is retried on the next request.
        opening.catch(() => (opening = null));
        return opening;
      };

      server.middlewares.use("/api", async (req, rawRes) => {
        const res = vercelResponse(rawRes);
        try {
          const url = new URL(req.url ?? "/", "http://localhost");
          const parts = url.pathname.split("/").filter(Boolean);
          const matched = matchRoute(routes, parts);
          if (!matched) return void res.status(404).json({ error: `no such API route: /api/${parts.join("/")}` });

          const db = await database();
          const mod = (await load(matched.route.file)) as {
            default: (req: unknown, res: unknown) => unknown;
            config?: { api?: { bodyParser?: boolean } };
          };

          const query: Record<string, string | string[]> = { ...matched.params };
          for (const key of new Set(url.searchParams.keys())) {
            const all = url.searchParams.getAll(key);
            query[key] = all.length > 1 ? all : all[0];
          }
          const request = req as IncomingMessage & { query?: unknown; body?: unknown };
          request.query = query;
          if (mod.config?.api?.bodyParser !== false && req.method !== "GET" && req.method !== "HEAD") {
            const raw = await readBody(req);
            const type = String(req.headers["content-type"] ?? "");
            if (raw.length === 0) request.body = undefined;
            else if (type.includes("application/json")) {
              try {
                request.body = JSON.parse(raw.toString("utf8"));
              } catch {
                return void res.status(400).json({ error: "invalid JSON body" });
              }
            } else request.body = raw.toString("utf8");
          }

          // Difference 1 in the header: a signed-in wallet is an approved
          // creator here. The response is held until the row exists, so the
          // page's next request (creator-status) already sees it.
          const isWalletSignIn =
            matched.route.name === "/api/auth/[action]" && matched.params.action === "wallet-session";
          const realEnd = res.end.bind(res) as (...args: unknown[]) => unknown;
          let held: unknown[] | null = null;
          if (isWalletSignIn) {
            (res as { end: unknown }).end = (...args: unknown[]) => {
              held = args;
              return res;
            };
          }

          await mod.default(request, res);

          if (isWalletSignIn) {
            const wallet = String((request.body as { pubkey?: unknown } | undefined)?.pubkey ?? "").toLowerCase();
            if (res.statusCode === 200 && /^0x[0-9a-f]{40}$/.test(wallet)) {
              const { sql } = await import("drizzle-orm");
              await db.execute(
                sql`INSERT INTO creators (wallet, status, tier, decided_at) VALUES (${wallet}, 'approved', 'extended', now()) ON CONFLICT (wallet) DO NOTHING`
              );
            }
            realEnd(...(held ?? []));
          }
        } catch (err) {
          server.config.logger.error(`[local api] ${req.method} ${req.url}: ${(err as Error).stack ?? err}`);
          if (!res.headersSent) res.status(500).json({ error: (err as Error).message || "internal error" });
          else if (!res.writableEnded) res.end();
        }
      });
    },
  };
}
