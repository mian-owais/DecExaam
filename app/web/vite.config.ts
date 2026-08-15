import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import mkcert from "vite-plugin-mkcert";

// @solana/web3.js and @coral-xyz/anchor assume a Node-like environment
// (Buffer, process); nodePolyfills() shims that for the browser bundle.
//
// mkcert() serves over HTTPS with a locally-trusted cert -- crypto.subtle is
// only available in a secure context (HTTPS or localhost), and this app is
// tested over LAN IP from a phone, which plain HTTP can't satisfy.
export default defineConfig({
  plugins: [react(), nodePolyfills({ globals: { Buffer: true, process: true } }), mkcert()],
  server: {
    port: 5173,
    host: true,
  },
});
