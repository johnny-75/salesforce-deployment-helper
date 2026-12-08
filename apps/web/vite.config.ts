import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Plain client-side build: `vite build` writes static files to dist/ for any static host.
// The host must send unknown paths to index.html (nginx: try_files $uri /index.html)
// and route /api to the API service.
export default defineConfig({
  plugins: [
    // Must come before the React plugin. Client-side file routing only.
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "./src") },
  },
  server: {
    host: "::",
    port: 8080,
    allowedHosts: true,
    proxy: {
      // The NestJS API runs on :3000 without the /api prefix.
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ""),
      },
    },
  },
  build: { outDir: "dist" },
});
