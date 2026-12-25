import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Cross-origin isolation, so the prover may use threads.
const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
const page = (name) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  server: { headers },
  preview: { headers },
  appType: "mpa", // a missing page is an error, not the landing page
  worker: { format: "es" },
  // These two find their .wasm next to their own file, which pre-bundling would move.
  optimizeDeps: { exclude: ["@noir-lang/acvm_js", "@noir-lang/noirc_abi"] },
  build: { target: "esnext", rollupOptions: { input: ["index.html", "demo.html", "company.html", "lunch.html", "adviser.html", "docs.html"].map(page) } },
});
