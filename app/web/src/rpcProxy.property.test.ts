import { test } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/rpc.js";

const UPSTREAM = "https://devnet.example-provider.com/?api-key=SUPERSECRET";

type Captured = { status: number; body: unknown; headers: Record<string, string> };

/** Minimal stand-ins for Vercel's req/res, capturing what the handler emits. */
function harness(init: {
  method?: string;
  body?: unknown;
  origin?: string;
  host?: string;
  ip?: string;
}) {
  const req = {
    method: init.method ?? "POST",
    body: init.body,
    query: {},
    headers: {
      host: init.host ?? "decexam-dev.vercel.app",
      ...(init.origin ? { origin: init.origin } : {}),
      "x-forwarded-for": init.ip ?? "203.0.113.7",
    },
  };
  const captured: Captured = { status: 0, body: undefined, headers: {} };
  const res = {
    setHeader: (k: string, v: string) => void (captured.headers[k.toLowerCase()] = String(v)),
    status(code: number) {
      captured.status = code;
      return this;
    },
    json: (value: unknown) => void (captured.body = value),
    send: (value: unknown) => void (captured.body = value),
  };
  // The handler's parameter types come from @vercel/node; these stand-ins
  // carry only the surface it actually touches.
  return { req: req as never, res: res as never, captured };
}

/** Replaces global fetch for one call, restoring it afterwards. */
async function withUpstream(
  respond: (url: string, init: RequestInit) => Response | Error,
  run: () => Promise<void>
) {
  const seen: { url: string; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    seen.push({ url: String(url), body: String(init.body ?? "") });
    const outcome = respond(String(url), init);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }) as typeof globalThis.fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
  return seen;
}

const rpcOk = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 }), { status: 200 });
const getSlot = { jsonrpc: "2.0", id: 1, method: "getSlot" };

/** Each test gets a distinct IP so the per-instance rate limiter doesn't bleed across them. */
let ipCounter = 0;
const nextIp = () => `198.51.100.${(ipCounter += 1) % 250}`;

test("a configured relay forwards an allowed method and passes the status through", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const { req, res, captured } = harness({ body: getSlot, ip: nextIp() });

  const seen = await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, UPSTREAM);
  assert.deepEqual(JSON.parse(seen[0].body), getSlot, "body reaches upstream unchanged");
  assert.equal(captured.headers["cache-control"], "no-store");
});

test("an unconfigured relay answers 503, which the client treats as retriable", async () => {
  delete process.env.SOLANA_FALLBACK_RPC_URL;
  const { req, res, captured } = harness({ body: getSlot, ip: nextIp() });

  await handler(req, res);

  // 503 is in rpcFailover's RETRIABLE_STATUSES, so a misconfigured relay
  // sends traffic back to the primary rather than failing the request.
  assert.equal(captured.status, 503);
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
});

test("a method outside the allowlist is refused without contacting upstream", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const { req, res, captured } = harness({
    body: { jsonrpc: "2.0", id: 1, method: "getAssetsByOwner" },
    ip: nextIp(),
  });

  const seen = await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 403);
  assert.deepEqual(seen, [], "an unknown method must not reach the paid provider");
});

test("a cross-origin browser request is refused", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const { req, res, captured } = harness({
    body: getSlot,
    origin: "https://evil.example",
    ip: nextIp(),
  });

  const seen = await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 403);
  assert.deepEqual(seen, []);
});

test("the app's own origin is accepted", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const { req, res, captured } = harness({
    body: getSlot,
    origin: "https://decexam-dev.vercel.app",
    host: "decexam-dev.vercel.app",
    ip: nextIp(),
  });

  await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 200);
});

test("an upstream failure never leaks the provider url or its key", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const { req, res, captured } = harness({ body: getSlot, ip: nextIp() });

  await withUpstream(
    () => new Error(`connect ECONNREFUSED ${UPSTREAM}`),
    () => handler(req, res)
  );

  assert.equal(captured.status, 502);
  const serialised = JSON.stringify(captured);
  assert.ok(!serialised.includes("SUPERSECRET"), "the key must never reach the client");
  assert.ok(!serialised.includes("example-provider"), "nor the upstream host");
});

test("an oversized batch is rejected", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const batch = Array.from({ length: 40 }, (_, i) => ({ ...getSlot, id: i }));
  const { req, res, captured } = harness({ body: batch, ip: nextIp() });

  const seen = await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 400);
  assert.deepEqual(seen, []);
});

test("a batch of allowed methods is forwarded as one request", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const batch = [getSlot, { jsonrpc: "2.0", id: 2, method: "getAccountInfo" }];
  const { req, res, captured } = harness({ body: batch, ip: nextIp() });

  const seen = await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 200);
  assert.equal(seen.length, 1, "a batch must not fan out into several upstream calls");
});

test("one bad method poisons the whole batch", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const batch = [getSlot, { jsonrpc: "2.0", id: 2, method: "getAssetsByOwner" }];
  const { req, res, captured } = harness({ body: batch, ip: nextIp() });

  const seen = await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 403);
  assert.deepEqual(seen, [], "an allowlisted method must not smuggle a sibling through");
});

test("a non-POST request is refused", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const { req, res, captured } = harness({ method: "GET", ip: nextIp() });

  await handler(req, res);

  assert.equal(captured.status, 405);
});

test("a flood from one address is rate limited", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const ip = nextIp();
  let last = 0;

  await withUpstream(
    () => rpcOk(),
    async () => {
      for (let i = 0; i < 260; i += 1) {
        const { req, res, captured } = harness({ body: getSlot, ip });
        await handler(req, res);
        last = captured.status;
      }
    }
  );

  assert.equal(last, 429, "the ceiling must actually bite");
});

test("one caller's flood does not throttle everyone else", async () => {
  process.env.SOLANA_FALLBACK_RPC_URL = UPSTREAM;
  const { req, res, captured } = harness({ body: getSlot, ip: nextIp() });

  await withUpstream(() => rpcOk(), () => handler(req, res));

  assert.equal(captured.status, 200, "the limit is per address, not global");
});
