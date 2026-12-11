/**
 * r2-cdn — a personal CDN on Cloudflare Workers + R2.
 *
 * Routes
 *   GET /health   liveness probe
 *   GET /         short usage text
 */
import type { Env } from "./env";
import { error, text } from "./http";

const USAGE = `Personal CDN.

Download:  curl -fLO https://<this-host>/<path/to/file>
`;

export default {
  async fetch(request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
    try {
      return route(request);
    } catch (err) {
      // Never leak internals; log for `wrangler tail` / Workers Logs.
      console.error("unhandled error", err);
      return error(500, "internal error");
    }
  },
} satisfies ExportedHandler<Env>;

function route(request: Request): Response {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return text("ok\n");
  if (pathname === "/") return text(USAGE);
  return error(404, "not found");
}
