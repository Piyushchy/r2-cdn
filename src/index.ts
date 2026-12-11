/**
 * r2-cdn — a personal CDN on Cloudflare Workers + R2.
 *
 * Routes
 *   GET  /health        liveness probe
 *   GET  /              short usage text
 *   GET|HEAD /<key>     public download (curl-friendly)
 */
import type { Env } from "./env";
import { serveFile } from "./files";
import { error, text } from "./http";
import { parseKey } from "./keys";

const USAGE = `Personal CDN.

Download:  curl -fLO https://<this-host>/<path/to/file>
`;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      // Never leak internals; log for `wrangler tail` / Workers Logs.
      console.error("unhandled error", err);
      return error(500, "internal error");
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const path = new URL(request.url).pathname;

  if (path === "/health") return text("ok\n");

  // Everything else is a public file read.
  if (request.method === "OPTIONS") return preflight();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return error(405, "method not allowed", { Allow: "GET, HEAD, OPTIONS" });
  }
  if (path === "/") return text(USAGE);

  const key = parseKey(path.slice(1));
  if (!key.ok) return error(400, key.reason);
  return serveFile(request, env, ctx, key.key);
}

/** CORS preflight for cross-origin GETs (fonts, scripts, fetch()). */
function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Range, If-None-Match, If-Modified-Since",
      "Access-Control-Max-Age": "86400",
    },
  });
}
