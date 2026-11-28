import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type { Plugin } from "vite";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import mkcert from "vite-plugin-mkcert";
import { localApiPlugin } from "./devApi";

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

// nodePolyfills() shims Node's `Buffer` and `process` globals for the
// browser bundle, for dependencies that assume a Node-like environment.
//
// mkcert() serves over HTTPS with a locally-trusted cert -- crypto.subtle is
// only available in a secure context (HTTPS or localhost), and this app is
// tested over LAN IP from a phone, which plain HTTP can't satisfy.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  // The in-process backend (devApi.ts) serves whichever network the app
  // targets, with a separate local database for each.
  const evmNetwork = (env.VITE_EVM_NETWORK ?? "localhost").trim().toLowerCase() === "fuji" ? "fuji" : "localhost";
  return {
  plugins: [
    react(),
    nodePolyfills({ globals: { Buffer: true, process: true } }),
    // HTTPS is for testing from a phone over the LAN. On the same machine
    // `localhost` is already a secure context, and mkcert's first run stops
    // on a Windows "trust this certificate?" dialog, so `npm run dev:http`
    // (`vite --mode http`) and `npm run dev:fuji` (`vite --mode fuji`) skip it. `import.meta.env.DEV` is unaffected
    // by the mode: it follows `vite` vs `vite build`.
    ...(mode === "http" || mode === "fuji" ? [] : [mkcert()]),
    storageMiddlewarePlugin(),
    localApiPlugin(env.VITE_LOCAL_API !== "off", evmNetwork),
  ],
  server: {
    port: 5173,
    host: true,
  },
  };
});
