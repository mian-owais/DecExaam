import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import mkcert from "vite-plugin-mkcert";

/**
 * Dev-only shared blob store, backed by the filesystem on whatever machine
 * runs `vite`, exposed at /__storage/:key. Backs src/storage.ts's
 * "off-chain" question-paper content -- a real deployment would use
 * IPFS/Arweave here, which is naturally reachable from every device. The
 * previous stand-in (browser localStorage) is scoped to one browser on one
 * device, so a teacher's laptop and a student's phone can never see the
 * same content no matter how the network is wired -- this endpoint being
 * on the dev server itself means every device already reaches it (it's
 * the same origin they're loading the app from).
 */
function storageMiddlewarePlugin(): Plugin {
  const dir = join(dirname(fileURLToPath(import.meta.url)), ".storage-cache");
  return {
    name: "decexam-storage-middleware",
    configureServer(server) {
      mkdirSync(dir, { recursive: true });
      server.middlewares.use("/__storage/", (req, res) => {
        // Strip any query string before treating the rest as the key --
        // blogImages.ts's `?contentType=` param (read only by the
        // deployed api/storage/[key].ts function; this dev shim ignores
        // content type entirely and just writes raw bytes) would
        // otherwise fail the hex check below and 400 every image upload
        // started from `npm run dev`.
        const key = (req.url ?? "").replace(/^\/+/, "").split("?")[0];
        if (!/^[a-f0-9]{64}$/.test(key)) {
          res.statusCode = 400;
          res.end("bad key");
          return;
        }
        const path = join(dir, key);
        if (req.method === "PUT") {
          const chunks: Buffer[] = [];
          req.on("data", (c) => chunks.push(c));
          req.on("end", () => {
            writeFileSync(path, Buffer.concat(chunks));
            res.statusCode = 204;
            res.end();
          });
          return;
        }
        if (req.method === "GET") {
          if (!existsSync(path)) {
            res.statusCode = 404;
            res.end("not found");
            return;
          }
          res.statusCode = 200;
          res.end(readFileSync(path));
          return;
        }
        res.statusCode = 405;
        res.end("method not allowed");
      });
    },
  };
}

// @solana/web3.js and @coral-xyz/anchor assume a Node-like environment
// (Buffer, process); nodePolyfills() shims that for the browser bundle.
//
// mkcert() serves over HTTPS with a locally-trusted cert -- crypto.subtle is
// only available in a secure context (HTTPS or localhost), and this app is
// tested over LAN IP from a phone, which plain HTTP can't satisfy.
/**
 * Fails a production build when the browser-facing fallback RPC URL looks
 * like a provider endpoint carrying a credential.
 *
 * Every `VITE_` variable is inlined into the public bundle, so putting a
 * keyed provider URL in `VITE_SOLANA_FALLBACK_RPC_URL` publishes that key
 * to anyone who reads the JS -- and the provider's own "allowed domains"
 * rule was measured here not to enforce (requests with a forged `Origin`,
 * and with none at all, were served), so nothing else was stopping it
 * being lifted and used elsewhere. The supported value is `/api/rpc`,
 * this app's own relay, which keeps the real URL in the server-only
 * `SOLANA_FALLBACK_RPC_URL`. See src/rpcConfig.ts's SECURITY note.
 *
 * A build-time check rather than a runtime one: by runtime the key is
 * already in the bundle, so the only useful place to refuse is before the
 * artifact exists. Dev is exempt -- a local build is not published, and
 * failing `npm run dev` over it would just teach people to unset the
 * guard.
 */
function fallbackRpcGuardPlugin(): Plugin {
  const SUSPICIOUS = [
    /[?&](api[-_]?key|key|token|access[-_]?token)=/i,
    /helius|quicknode|alchemy|ankr|triton|syndica|chainstack/i,
  ];
  return {
    name: "decexam-fallback-rpc-guard",
    apply: "build",
    config(_config, { mode }) {
      if (mode !== "production") return;
      const value = (process.env.VITE_SOLANA_FALLBACK_RPC_URL ?? "").trim();
      if (!value) return;
      // A same-origin relay path is the supported configuration.
      if (value.startsWith("/")) return;
      const hit = SUSPICIOUS.find((re) => re.test(value));
      if (hit) {
        throw new Error(
          "VITE_SOLANA_FALLBACK_RPC_URL looks like a keyed provider URL, and every VITE_ " +
            "variable is inlined into the public bundle -- this would publish the credential.\n" +
            "Set it to '/api/rpc' and put the provider URL in the server-only " +
            "SOLANA_FALLBACK_RPC_URL instead (see src/rpcConfig.ts).\n" +
            `Matched: ${hit}`
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({ globals: { Buffer: true, process: true } }),
    mkcert(),
    storageMiddlewarePlugin(),
    fallbackRpcGuardPlugin(),
  ],
  server: {
    port: 5173,
    host: true,
  },
});
