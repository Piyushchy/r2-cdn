/**
 * Object-key validation.
 *
 * Every path the Worker turns into an R2 key passes through `parseKey`, so the
 * rules live in one place: no traversal segments, no empty segments, no control
 * characters, and nothing that collides with the Worker's own routes.
 */

/** First path segments owned by the Worker itself; files cannot use them. */
export const RESERVED_PREFIXES = new Set(["admin", "api", "health"]);

/** R2 allows up to 1024 bytes per key. */
export const MAX_KEY_BYTES = 1024;

export type KeyResult = { ok: true; key: string } | { ok: false; reason: string };

/**
 * Turn a raw, percent-encoded URL path fragment (without the leading slash)
 * into a validated R2 key.
 */
export function parseKey(rawPath: string): KeyResult {
  let key: string;
  try {
    key = decodeURIComponent(rawPath);
  } catch {
    return { ok: false, reason: "path is not valid percent-encoding" };
  }

  if (key.length === 0) return { ok: false, reason: "key is empty" };
  if (new TextEncoder().encode(key).byteLength > MAX_KEY_BYTES) {
    return { ok: false, reason: `key is longer than ${MAX_KEY_BYTES} bytes` };
  }
  // C0 controls, DEL and backslashes have no business in a URL path key.
  if (/[\u0000-\u001f\u007f\\]/.test(key)) {
    return { ok: false, reason: "key contains control characters or backslashes" };
  }

  const segments = key.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    return { ok: false, reason: "key has empty, '.' or '..' segments" };
  }
  if (RESERVED_PREFIXES.has(segments[0]!.toLowerCase())) {
    return { ok: false, reason: `'${segments[0]}' is a reserved prefix` };
  }

  return { ok: true, key };
}

/** Percent-encode a key for use in a URL, keeping '/' separators readable. */
export function encodeKey(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}
