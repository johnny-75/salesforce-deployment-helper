import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";

// Plain client-side build: `vite build` writes static files to dist/ for any static host.
// The host must send unknown paths to index.html (nginx: try_files $uri /index.html)
// and route /api to the API service.
// Where the dev server sends /api. The built app always calls relative /api and is not affected.
// - Team machines: the NestJS API on :3000, which has no /api prefix (server.proxy below).
// - Lovable's preview (no API on :3000 there), or API_PROXY_TARGET set: a deployed API that
//   keeps its own path, for example https://staging.felizen.com/api (remoteApi below).
const remoteApiUrl =
  process.env["API_PROXY_TARGET"] ??
  (process.env["LOVABLE_SANDBOX"] ? "https://staging.felizen.com/api" : undefined);

/** Dev-only: forwards /api to a deployed API. A plugin, because it must adjust two headers. */
function remoteApi(remote: string): Plugin {
  const target = new URL(remote);
  const basePath = target.pathname.replace(/\/$/, "");
  const projectId = process.env["LOVABLE_PROJECT_ID"];

  // The API only accepts its own origin. Vouch for a request only when it comes from this dev
  // server's own pages; any other origin is passed on unchanged, and the API refuses it.
  const isOwnPage = (origin: string, req: IncomingMessage) => {
    if (!URL.canParse(origin)) return false;
    const { host, hostname } = new URL(origin);
    const served = [
      req.headers["x-forwarded-host"],
      req.headers.host,
      process.env["LOVABLE_PREVIEW_HOST"],
    ];
    if (served.includes(host)) return true;
    return (
      projectId !== undefined &&
      hostname.includes(projectId) &&
      /\.(lovable\.app|lovableproject\.com)$/.test(hostname)
    );
  };

  const forward = async (req: IncomingMessage, res: ServerResponse) => {
    const headers = new Headers();
    for (const name of ["accept", "content-type", "cookie"]) {
      const value = req.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    const origin = req.headers.origin;
    if (origin) headers.set("origin", isOwnPage(origin, req) ? target.origin : origin);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const hasBody = req.method !== "GET" && req.method !== "HEAD" && chunks.length > 0;
    const response = await fetch(`${target.origin}${basePath}${req.url ?? ""}`, {
      method: req.method ?? "GET",
      headers,
      redirect: "manual",
      ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
    });
    res.statusCode = response.status;
    for (const name of ["content-type", "cache-control", "location"]) {
      const value = response.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    // The preview runs inside Lovable's editor frame, where SameSite=Lax and Strict cookies are dropped.
    const cookies = response.headers
      .getSetCookie()
      .map((cookie) => cookie.replace(/;\s*SameSite=(?:Lax|Strict)/i, "; SameSite=None"));
    if (cookies.length > 0) res.setHeader("set-cookie", cookies);
    res.end(Buffer.from(await response.arrayBuffer()));
  };

  return {
    name: "sfdh-remote-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/api", (req, res) => {
        forward(req, res).catch(() => {
          res.statusCode = 502;
          res.end();
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [
    // Must come before the React plugin. Client-side file routing only.
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    ...(remoteApiUrl ? [remoteApi(remoteApiUrl)] : []),
  ],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "./src") },
  },
  server: {
    host: "::",
    port: 8080,
    allowedHosts: true,
    proxy: remoteApiUrl
      ? {}
      : {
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
