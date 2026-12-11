/**
 * Small helpers for building consistent HTTP responses.
 */

/** Headers added to every response the Worker produces. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/** Return a JSON response with security headers applied. */
export function json(body: unknown, status = 200, extra: HeadersInit = {}): Response {
  const headers = new Headers(extra);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  applySecurityHeaders(headers);
  return new Response(JSON.stringify(body, null, 2) + "\n", { status, headers });
}

/** Return a JSON error of the shape `{ "error": "..." }`. */
export function error(status: number, message: string, extra: HeadersInit = {}): Response {
  return json({ error: message }, status, extra);
}

/** Return a plain-text response (handy for curl users). */
export function text(body: string, status = 200, extra: HeadersInit = {}): Response {
  const headers = new Headers(extra);
  headers.set("Content-Type", "text/plain; charset=utf-8");
  applySecurityHeaders(headers);
  return new Response(body, { status, headers });
}

/** Mutates `headers`, adding the shared security headers. */
export function applySecurityHeaders(headers: Headers): Headers {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return headers;
}

/** Lower-case hex encoding of a byte array. */
export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 of the empty string; the required body hash for bodiless requests. */
export const EMPTY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
