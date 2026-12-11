/**
 * Runtime bindings and configuration for the Worker.
 *
 * Non-sensitive defaults live in `wrangler.jsonc` under `vars`. Anything
 * personal (your e-mail, your public keys, the Access AUD tag) is set with
 * `wrangler secret put` so it never lands in the repository.
 */
export interface Env {
  /** R2 bucket that stores every file served by the CDN. */
  BUCKET: R2Bucket;

  /** Browser/edge cache lifetime in seconds for served files. Default: 3600. */
  CACHE_MAX_AGE?: string;

  /** Namespace passed to `ssh-keygen -Y sign -n`. Default: "cdn-upload". */
  SSH_NAMESPACE?: string;

  /**
   * Allowed upload keys in `authorized_keys` format (one per line).
   * Only `ssh-ed25519` keys are accepted.
   */
  OWNER_SSH_KEYS?: string;

  /** Max allowed difference between client timestamp and server clock. Default: 300. */
  MAX_CLOCK_SKEW_SECONDS?: string;

  /** Cloudflare Access team domain, e.g. "https://piyush.cloudflareaccess.com". */
  ACCESS_TEAM_DOMAIN?: string;

  /** Application Audience (AUD) tag of the Access application protecting /admin. */
  ACCESS_AUD?: string;

  /** Comma-separated list of e-mails allowed into the dashboard. */
  OWNER_EMAILS?: string;
}

/** Read an integer var, falling back to `fallback` when unset or invalid. */
export function intVar(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
