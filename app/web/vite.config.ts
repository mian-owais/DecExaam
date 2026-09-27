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
// A short, per-build identifier, surfaced in the sidebar. Exists because
// several "it's still broken" reports were impossible to separate from a
// stale cached build: sw.js serves /assets/*.js cache-first, so a browser
// holding a stale index.html can run an entire old build offline with
// nothing on screen to say so. Now one screenshot answers "which build?".
const BUILD_ID = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [
    react(),
    nodePolyfills({ globals: { Buffer: true, process: true } }),
    mkcert(),
    storageMiddlewarePlugin(),
  ],
  server: {
    port: 5173,
    host: true,
  },
});
