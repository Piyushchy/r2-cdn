/**
 * Authentication for write requests.
 *
 *  - `/api/*` → signed with your SSH key (for curl / the `cdn` CLI)
 *
 * Deny-by-default: if no keys are configured, every request is rejected
 * rather than silently allowed.
 */
import { intVar, type Env } from "./env";
import { EMPTY_SHA256 } from "./http";
import { parseAuthorizedKeys, SshSigError, verifySshSig } from "./sshsig";

export type AuthResult = { ok: true; identity: string } | { ok: false; status: number; reason: string };

/* ------------------------------------------------------------------ SSH */

/** Header names used by the signed API. */
export const SSH_HEADERS = {
  timestamp: "X-CDN-Timestamp",
  contentSha256: "X-Content-SHA256",
} as const;

/**
 * Build the exact string the client signs. Keep this in sync with
 * `scripts/cdn` (`sign_request`). Fields are newline-separated:
 *
 *     METHOD \n PATH?QUERY \n UNIX_TIMESTAMP \n HEX_SHA256_OF_BODY
 */
export function canonicalRequest(method: string, pathAndQuery: string, timestamp: string, sha256: string): string {
  return [method.toUpperCase(), pathAndQuery, timestamp, sha256.toLowerCase()].join("\n");
}

/**
 * Verify `Authorization: SSHSIG <base64>` on an API request.
 *
 * The signature binds method, path, a fresh timestamp and the body hash.
 * For uploads, the body hash is also handed to R2, which refuses to store the
 * object if the bytes do not match — so a signature can't be reused to store
 * different content.
 */
export async function authorizeSsh(request: Request, env: Env, now = Date.now()): Promise<AuthResult> {
  const keys = parseAuthorizedKeys(env.OWNER_SSH_KEYS);
  if (keys.length === 0) return { ok: false, status: 503, reason: "SSH uploads are not configured" };

  const header = request.headers.get("Authorization") ?? "";
  const match = /^SSHSIG\s+(\S+)$/i.exec(header);
  if (!match) return { ok: false, status: 401, reason: "missing SSHSIG authorization" };

  const timestamp = request.headers.get(SSH_HEADERS.timestamp) ?? "";
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, status: 401, reason: "missing or invalid timestamp" };
  const skew = Math.abs(now / 1000 - Number(timestamp));
  if (skew > intVar(env.MAX_CLOCK_SKEW_SECONDS, 300)) {
    return { ok: false, status: 401, reason: "timestamp outside allowed window; check your clock" };
  }

  const sha256 = (request.headers.get(SSH_HEADERS.contentSha256) ?? "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) return { ok: false, status: 401, reason: "missing or invalid body hash" };
  if (request.method !== "PUT" && sha256 !== EMPTY_SHA256) {
    return { ok: false, status: 400, reason: "only PUT requests may carry a body" };
  }

  const url = new URL(request.url);
  const message = new TextEncoder().encode(
    canonicalRequest(request.method, url.pathname + url.search, timestamp, sha256),
  );

  try {
    const key = await verifySshSig({
      signature: match[1]!,
      message,
      namespace: env.SSH_NAMESPACE || "cdn-upload",
      allowedKeys: keys,
    });
    return { ok: true, identity: `ssh:${key.comment}` };
  } catch (err) {
    const reason = err instanceof SshSigError ? err.message : "signature verification failed";
    return { ok: false, status: 401, reason };
  }
}
