import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Looptone server. The UI calls it with relative URLs, so dev and production share one path.
const server = "http://127.0.0.1:4517";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": server, "/stream": server, "/video": server } },
  // Karaoke's worker loads ONNX Runtime, whose code and WebAssembly come in separate files.
  worker: { format: "es" },
  optimizeDeps: { exclude: ["onnxruntime-web"] },
});
