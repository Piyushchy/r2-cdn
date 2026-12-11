# r2-cdn

A personal CDN built on **Cloudflare Workers + R2**.

- **Anyone can download** with plain `curl` (or a browser, `<script src>`, `<img>`, …).
- **Only you can upload**, in one of two ways:
  - **SSH key**: the `cdn` CLI signs each request with `ssh-keygen -Y sign` (the key you already use for GitHub).
  - **Google sign-in**: a drag-and-drop dashboard at `/admin`, protected by Cloudflare Access with Google as the login.

```bash
# download (no auth, resumable, cache-friendly)
curl -fLO https://cdn.example.com/img/logo.png

# upload with your SSH key
cdn put ./logo.png img/
cdn ls img/
cdn rm img/logo.png
```

## Why R2

| | R2 |
|---|---|
| Egress (downloads) | **Free**: R2 charges no bandwidth fees |
| Free tier | 10 GB-month storage, 1M writes, 10M reads per month |
| Edge | Served from Cloudflare's network through the Worker |
| API | S3-compatible, so `rclone`, `aws s3` etc. also work for bulk jobs |

For a personal CDN this usually costs nothing. See [Cloudflare's R2 pricing](https://developers.cloudflare.com/r2/pricing/).

## How it works

```
               curl / browser                       you
                     │                      ┌────────┴─────────┐
                     │                 cdn CLI             browser
                     │              (SSH signature)   (Google via Access)
                     ▼                      ▼                  ▼
        ┌──────────────────────── Cloudflare Worker ─────────────────────────┐
        │  GET /<key>          PUT|DELETE /api/files/*    /admin, /admin/api/* │
        │  public, cached      verify SSHSIG + timestamp  verify Access JWT    │
        │                      + body SHA-256             + owner e-mail       │
        └─────────────────────────────────┬───────────────────────────────────┘
                                          ▼
                                     R2 bucket
```

- **Public reads** stream straight from R2 with `ETag`, `Last-Modified`, range requests (`206`), conditional requests (`304`), CORS, and edge caching.
- **SSH uploads**: the client signs `METHOD`, `PATH`, a timestamp and the body's SHA-256. The Worker checks the signature against your public keys, rejects timestamps more than 5 minutes off, and asks R2 to verify the body hash, so a captured signature cannot store different bytes.
- **Dashboard uploads**: Cloudflare Access handles the Google login. The Worker still validates the Access JWT (signature, issuer, audience, expiry) and checks your e-mail, so a misconfigured policy cannot open the dashboard to anyone else.
- **Deny by default**: if SSH keys or Access settings are missing, the matching upload path returns `503` instead of allowing anything.

## Quick start

Full walkthrough: **[docs/SETUP.md](docs/SETUP.md)**. Short version:

```bash
git clone https://github.com/Piyushchy/r2-cdn && cd r2-cdn
npm ci
npx wrangler login
npx wrangler r2 bucket create cdn
npx wrangler secret put OWNER_SSH_KEYS    # paste: ssh-ed25519 AAAA... you@laptop
npx wrangler deploy

# client
cp scripts/cdn ~/.local/bin/cdn
export CDN_URL=https://r2-cdn.<you>.workers.dev
cdn put README.md
curl -fL "$CDN_URL/README.md"
```

## Documentation

- [docs/SETUP.md](docs/SETUP.md): bucket, deploy, custom domain, Google sign-in, CLI
- [docs/API.md](docs/API.md): HTTP API and the request-signing format
- [docs/SECURITY.md](docs/SECURITY.md): threat model, design decisions, limits
- [CHANGELOG.md](CHANGELOG.md)

## Development

```bash
npm ci
npm run dev        # local Worker with a local R2 bucket (copy .dev.vars.example → .dev.vars)
npm test           # unit + end-to-end tests (uses real ssh-keygen and curl when installed)
npm run check      # typecheck + tests + Worker build, same as CI
```

Branches follow `feat/*`, `fix/*`, `docs/*`, `chore/*` and are merged to `main` through pull requests. Bumping `version` in `package.json` and merging creates the `vX.Y.Z` tag and GitHub Release automatically (see `.github/workflows/release.yml`).

## License

[MIT](LICENSE) © Piyush Chaudhary
