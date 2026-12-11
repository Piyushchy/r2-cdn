/**
 * r2-cdn — a personal CDN on Cloudflare Workers + R2.
 *
 * Routes
 *   GET  /health                   liveness probe
 *   GET  /                         short usage text
 *   GET|HEAD /<key>                public download (curl-friendly)
 *
 *   GET    /api/files?prefix=      list    ┐
 *   PUT    /api/files/<key>        upload  ├ SSH-signed (scripts/cdn)
 *   DELETE /api/files/<key>        delete  ┘
 *
 *   GET    /admin                  dashboard ┐
 *   GET    /admin/api/files        list      ├ Google sign-in via Cloudflare Access
 *   PUT    /admin/api/files/<key>  upload    │
 *   DELETE /admin/api/files/<key>  delete    ┘
 */
import { adminPage } from "./admin";
import { authorizeAccess, authorizeSsh, type AuthResult } from "./auth";
import type { Env } from "./env";
import { deleteFile, describeObject, listFiles, putFile, serveFile } from "./files";
import { error, json, text } from "./http";
import { parseKey } from "./keys";

const USAGE = `Personal CDN.

Download:  curl -fLO https://<this-host>/<path/to/file>
Upload:    use the dashboard at /admin, or the 'cdn' CLI (SSH-key signed).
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
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/health") return text("ok\n");

  if (path === "/api/files" || path.startsWith("/api/files/")) {
    return handleApi(request, env, await authorizeSsh(request, env), path.slice("/api/files".length));
  }
  if (path === "/api" || path.startsWith("/api/")) return error(404, "unknown API route");

  if (path === "/admin" || path.startsWith("/admin/")) {
    const auth = await authorizeAccess(request, env);
    if (path === "/admin" || path === "/admin/") {
      if (!auth.ok) return error(auth.status, auth.reason);
      if (request.method !== "GET") return error(405, "method not allowed", { Allow: "GET" });
      return adminPage(auth.identity);
    }
    if (path === "/admin/api/files" || path.startsWith("/admin/api/files/")) {
      return handleApi(request, env, auth, path.slice("/admin/api/files".length));
    }
    return error(404, "not found");
  }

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

/**
 * Shared handler for the authenticated file API. `rest` is the part after
 * `/files`: "" for collection requests, "/<key>" for item requests.
 */
async function handleApi(request: Request, env: Env, auth: AuthResult, rest: string): Promise<Response> {
  if (!auth.ok) return error(auth.status, auth.reason);
  const origin = new URL(request.url).origin;

  if (rest === "" || rest === "/") {
    if (request.method !== "GET") return error(405, "method not allowed", { Allow: "GET" });
    const params = new URL(request.url).searchParams;
    const limit = Number.parseInt(params.get("limit") ?? "100", 10) || 100;
    return json(await listFiles(env, origin, params.get("prefix") ?? "", params.get("cursor") ?? undefined, limit));
  }

  const key = parseKey(rest.slice(1));
  if (!key.ok) return error(400, key.reason);

  switch (request.method) {
    case "PUT": {
      let object: R2Object;
      try {
        object = await putFile(env, origin, key.key, request.body, {
          contentType: request.headers.get("Content-Type"),
          sha256: request.headers.get("X-Content-SHA256")?.toLowerCase() || undefined,
          uploadedBy: auth.identity,
        });
      } catch (err) {
        // R2 rejects the write when the body does not match the signed hash.
        console.warn("upload rejected", key.key, err);
        return error(400, "upload rejected: body does not match X-Content-SHA256");
      }
      console.log("uploaded", { key: key.key, size: object.size, by: auth.identity });
      return json(describeObject(origin, object), 201);
    }
    case "DELETE": {
      const existed = await deleteFile(env, origin, key.key);
      if (!existed) return error(404, "not found");
      console.log("deleted", { key: key.key, by: auth.identity });
      return new Response(null, { status: 204 });
    }
    default:
      return error(405, "method not allowed", { Allow: "PUT, DELETE" });
  }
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
