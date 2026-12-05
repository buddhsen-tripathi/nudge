import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const require = createRequire(import.meta.url);

// The MongoDB driver's URL parser (tr46) calls require("punycode/"), meaning the userland package. The Workers
// bundler treats it as the deprecated node builtin and leaves an unresolvable require(), so pin it to the package.
const punycode = {
  name: "nudge:punycode",
  enforce: "pre" as const,
  resolveId: (id: string) => (id === "punycode/" ? require.resolve("punycode/punycode.js") : null),
};

export default defineConfig({
  plugins: [
    punycode,
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "src/web/routes",
      generatedRouteTree: "src/web/routeTree.gen.ts",
    }),
    react(),
    tailwindcss(),
    // CF_PERSIST lets several dev servers run side by side without sharing local state.
    cloudflare(process.env.CF_PERSIST ? { persistState: { path: process.env.CF_PERSIST } } : {}),
  ],
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src/web", import.meta.url)) },
      { find: "@shared", replacement: fileURLToPath(new URL("./src/shared", import.meta.url)) },
    ],
  },
  environments: {
    nudge: { optimizeDeps: { rolldownOptions: { plugins: [punycode] } } },
  },
  build: {
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
  },
  cacheDir: process.env.VITE_CACHE_DIR ?? "node_modules/.vite",
  server: { port: Number(process.env.PORT ?? 5173), strictPort: true },
});
