import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// @solana/web3.js and @coral-xyz/anchor assume a Node-like environment
// (Buffer, process); nodePolyfills() shims that for the browser bundle.
export default defineConfig({
  plugins: [react(), nodePolyfills({ globals: { Buffer: true, process: true } })],
  server: {
    port: 5173,
  },
});
