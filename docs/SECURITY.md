# Security model

## Goals

1. Anyone can read files.
2. Only the owner can create, replace, list or delete files.
3. No long-lived secret is stored on client machines beyond the SSH key the owner already has.

## Upload paths

### SSH signatures (`/api/*`)

- **What is signed:** method, path and query, timestamp, body SHA-256 (see [API.md](API.md)).
- **Who may sign:** exact public-key match against `OWNER_SSH_KEYS`. Only Ed25519 is accepted, and verification uses the runtime's Web Crypto with no third-party crypto code.
- **Namespace:** signatures must use the `cdn-upload` namespace, so a signature made for git commits or anything else cannot be reused here, and the reverse.
- **Body binding:** the hash is passed to R2 as a `sha256` checksum, and R2 refuses to store bytes that don't match. A captured request cannot be replayed with different content.
- **Replay window:** requests older or newer than `MAX_CLOCK_SKEW_SECONDS` (default 5 min) are rejected. Inside that window, a captured request could be replayed exactly. That would re-upload the same bytes to the same key, or delete a file that is already being deleted. HTTPS makes capture impractical. This trade-off avoids needing a nonce store.
- **Private keys stay put:** the Worker only stores public keys, so leaking its configuration grants nothing.

### Google sign-in (`/admin*`)

- Cloudflare Access performs the Google OAuth login and issues a signed JWT.
- The Worker independently verifies that JWT (RS256 signature against the team's JWKS, issuer, audience, expiry) **and** requires the `email` claim to be in `OWNER_EMAILS`. A too-broad Access policy (for example "any Google account") still cannot get past the Worker.
- The dashboard sends a strict CSP (`default-src 'none'`, `frame-ancestors 'none'`), and file names are inserted with `textContent` only.

### Separation

The two paths share no credentials. SSH signatures are not accepted on `/admin/*`, and Access tokens are not accepted on `/api/*`.

## Serving

- Files are served with `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`. Uploaded HTML or SVG therefore cannot run script on the CDN's origin, where the dashboard lives.
- Keys are validated in one place (`src/keys.ts`): no `..`, no empty segments, no control characters, no reserved prefixes.
- Errors never include stack traces; details go to Workers Logs.

## Caching

Full `GET` responses are stored in the edge cache (Cache API) for `CACHE_MAX_AGE`. On upload or delete the Worker purges the cache **in the data centre that handled the write**. Other data centres may serve the old version until it expires. For assets that change, prefer versioned names (`app.3f9c1.js`) and reuse names only for files you don't overwrite. The Cache API is not available on `workers.dev`, so there every request reads from R2.

## Limits

- **Upload size:** Workers accept request bodies up to 100 MB on the Free and Pro plans. For larger files, use `npx wrangler r2 object put cdn/<key> --file <file> --remote` or any S3 client with an R2 API token. Those files are still served by the Worker.
- **Key types:** only `ssh-ed25519`. Hardware-backed `sk-ssh-ed25519` keys are not supported yet.

## Reporting

Open a private security advisory on the GitHub repository instead of a public issue.
