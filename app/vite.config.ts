import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "process"], globals: { Buffer: true, process: true, global: true } })],
  resolve: { alias: [
    { find: "rpc-websockets/dist/lib/client/websocket.browser", replacement: fileURLToPath(new URL("./src/shims/rpc-ws.ts", import.meta.url)) },
    { find: /^rpc-websockets\/dist\/lib\/client$/, replacement: fileURLToPath(new URL("./src/shims/rpc-client.ts", import.meta.url)) },
  ] },
  build: { chunkSizeWarningLimit: 4000 },
});
