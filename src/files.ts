/**
 * File operations backed by R2: public serving plus the write/list/delete
 * primitives used by both authenticated APIs (SSH and dashboard).
 */
import { intVar, type Env } from "./env";
import { applySecurityHeaders, error } from "./http";
import { encodeKey } from "./keys";

/** Extension → MIME type for common CDN assets (used when the client sends none). */
const MIME_TYPES: Record<string, string> = {
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  html: "text/html; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  pdf: "application/pdf",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  wasm: "application/wasm",
};

/** Guess a Content-Type from the key's extension. */
export function guessContentType(key: string): string {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

/** Cache key used with the Cache API; always a plain GET of the canonical URL. */
function cacheKey(origin: string, key: string): Request {
  return new Request(`${origin}/${encodeKey(key)}`, { method: "GET" });
}

/** The Cache API only exists inside the Workers runtime (and not on workers.dev). */
function edgeCache(): Cache | undefined {
  return typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : undefined;
}

/**
 * Serve `key` publicly. Supports HEAD, Range requests (206), conditional
 * requests (304/412) and edge caching of full GET responses.
 */
export async function serveFile(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  key: string,
): Promise<Response> {
  const url = new URL(request.url);
  const isRange = request.headers.has("Range");
  const isConditional = request.headers.has("If-None-Match") || request.headers.has("If-Modified-Since");
  const cache = edgeCache();
  // Only plain full-body GETs are cached; everything else goes straight to R2.
  const cacheable = request.method === "GET" && !isRange && !isConditional && !url.searchParams.has("download");

  if (cacheable && cache) {
    const hit = await cache.match(cacheKey(url.origin, key));
    if (hit) return hit;
  }

  let object: R2ObjectBody | R2Object | null;
  try {
    object =
      request.method === "HEAD"
        ? await env.BUCKET.head(key)
        : await env.BUCKET.get(key, { range: request.headers, onlyIf: request.headers });
  } catch {
    // R2 throws for unsatisfiable ranges.
    return error(416, "requested range not satisfiable");
  }
  if (object === null) return error(404, "not found");

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Last-Modified", object.uploaded.toUTCString());
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", `public, max-age=${intVar(env.CACHE_MAX_AGE, 3600)}`);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, ETag");
  // Uploaded HTML/SVG must never run script on this origin (the dashboard lives here).
  headers.set("Content-Security-Policy", "sandbox");
  applySecurityHeaders(headers);
  if (url.searchParams.has("download")) {
    const name = key.slice(key.lastIndexOf("/") + 1);
    headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  }

  if (request.method === "HEAD") {
    headers.set("Content-Length", String(object.size));
    return new Response(null, { status: 200, headers });
  }

  // A get() that failed its precondition returns metadata without a body.
  const body = "body" in object ? (object as R2ObjectBody).body : null;
  if (!body) {
    const status = request.headers.has("If-Match") || request.headers.has("If-Unmodified-Since") ? 412 : 304;
    return new Response(null, { status, headers });
  }

  if (isRange && object.range && "offset" in object.range) {
    const offset = object.range.offset ?? 0;
    const length = object.range.length ?? object.size - offset;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(body, { status: 206, headers });
  }

  headers.set("Content-Length", String(object.size));
  const response = new Response(body, { status: 200, headers });
  if (cacheable && cache) ctx.waitUntil(cache.put(cacheKey(url.origin, key), response.clone()));
  return response;
}

export interface PutOptions {
  /** Content-Type to store; guessed from the extension when omitted. */
  contentType?: string | null;
  /** Expected hex SHA-256 of the body. R2 rejects the write if it differs. */
  sha256?: string;
  /** Who uploaded it (stored as custom metadata for auditing). */
  uploadedBy: string;
}

/** Store `body` at `key` and evict any stale edge-cached copy. */
export async function putFile(
  env: Env,
  origin: string,
  key: string,
  body: ReadableStream | ArrayBuffer | null,
  opts: PutOptions,
): Promise<R2Object> {
  const contentType = opts.contentType && opts.contentType !== "application/x-www-form-urlencoded"
    ? opts.contentType
    : guessContentType(key);
  const object = await env.BUCKET.put(key, body ?? new ArrayBuffer(0), {
    httpMetadata: { contentType },
    customMetadata: { uploadedBy: opts.uploadedBy },
    ...(opts.sha256 ? { sha256: opts.sha256 } : {}),
  });
  await purge(origin, key);
  return object;
}

/** Delete `key`. Returns false when it did not exist. */
export async function deleteFile(env: Env, origin: string, key: string): Promise<boolean> {
  const existing = await env.BUCKET.head(key);
  if (!existing) return false;
  await env.BUCKET.delete(key);
  await purge(origin, key);
  return true;
}

export interface FileInfo {
  key: string;
  size: number;
  etag: string;
  uploaded: string;
  contentType?: string;
  url: string;
}

/** List files under `prefix`, paginated with an opaque cursor. */
export async function listFiles(
  env: Env,
  origin: string,
  prefix: string,
  cursor: string | undefined,
  limit = 100,
): Promise<{ files: FileInfo[]; cursor?: string }> {
  const result = await env.BUCKET.list({
    prefix: prefix || undefined,
    cursor,
    limit: Math.min(Math.max(limit, 1), 1000),
    // Runtime option missing from some workers-types releases; needed to get contentType back.
    include: ["httpMetadata"],
  } as R2ListOptions);
  return {
    files: result.objects.map((o) => ({
      key: o.key,
      size: o.size,
      etag: o.etag,
      uploaded: o.uploaded.toISOString(),
      contentType: o.httpMetadata?.contentType,
      url: `${origin}/${encodeKey(o.key)}`,
    })),
    cursor: result.truncated ? result.cursor : undefined,
  };
}

/**
 * Remove the local data centre's cached copy. Other data centres expire on
 * their own after CACHE_MAX_AGE (see docs/SECURITY.md → "Caching").
 */
async function purge(origin: string, key: string): Promise<void> {
  await edgeCache()?.delete(cacheKey(origin, key));
}

/** Shape returned to clients after an upload. */
export function describeObject(origin: string, object: R2Object): FileInfo {
  return {
    key: object.key,
    size: object.size,
    etag: object.etag,
    uploaded: object.uploaded.toISOString(),
    contentType: object.httpMetadata?.contentType,
    url: `${origin}/${encodeKey(object.key)}`,
  };
}
