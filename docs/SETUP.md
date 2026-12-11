# Setup

This takes about 15 minutes. You need a Cloudflare account (free plan is fine), Node.js 20+, and an Ed25519 SSH key.

## 1. Bucket and first deploy

```bash
npm ci
npx wrangler login                      # opens a browser once
npx wrangler r2 bucket create cdn       # name must match wrangler.jsonc
npx wrangler deploy
```

Wrangler prints a URL like `https://r2-cdn.<subdomain>.workers.dev`. At this point downloads work, and uploads return `503` because no uploader is configured yet. That is the deny-by-default behaviour.

> R2 must be enabled once in the dashboard (**R2 Object Storage → Get started**). It may ask for a payment method even if you stay within the free tier.

## 2. SSH uploads

Use an existing key or create one:

```bash
ssh-keygen -t ed25519 -C "piyush@laptop"     # skip if ~/.ssh/id_ed25519 exists
cat ~/.ssh/id_ed25519.pub
```

Allow it (you can paste several lines, one per device):

```bash
npx wrangler secret put OWNER_SSH_KEYS
# paste the .pub line(s), then Ctrl-D
```

Install the client (Linux, macOS, WSL, or Git Bash on Windows):

```bash
install -m 755 scripts/cdn ~/.local/bin/cdn
echo 'export CDN_URL=https://r2-cdn.<subdomain>.workers.dev' >> ~/.bashrc
# optional: export CDN_SSH_KEY=~/.ssh/other_key   (default ~/.ssh/id_ed25519)
```

Try it:

```bash
cdn put ./photo.jpg img/      # → img/photo.jpg
cdn ls
curl -fLO "$CDN_URL/img/photo.jpg"
```

If your key has a passphrase, load it into `ssh-agent` first (`ssh-add`). You can also point `CDN_SSH_KEY` at the `.pub` file and the agent will do the signing.

## 3. Custom domain (recommended)

Two reasons to use one: the Cache API (edge caching) does not run on `workers.dev`, and Cloudflare Access needs a domain on your account.

1. Add your domain to Cloudflare. A free `is-a.dev`-style subdomain will not work; the zone itself has to be on Cloudflare.
2. In `wrangler.jsonc`, uncomment and edit:
   ```jsonc
   "routes": [{ "pattern": "cdn.example.com", "custom_domain": true }],
   ```
3. `npx wrangler deploy`. Cloudflare creates the DNS record and certificate.

## 4. Google sign-in for the dashboard

The dashboard lives at `/admin`. Cloudflare Access (part of Zero Trust, free for up to 50 users) puts a Google login in front of it.

1. **Zero Trust dashboard** → pick a team name. Your team domain is `https://<team>.cloudflareaccess.com`.
2. **Google login method**: *Settings → Authentication → Login methods → Add new → Google*. Follow the on-screen steps to create an OAuth client in Google Cloud Console with redirect URI `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`, then paste the client ID and secret.
3. **Application**: *Access → Applications → Add → Self-hosted*
   - Domain: `cdn.example.com`, path: `admin` (this covers `/admin/*` too)
   - Identity providers: Google only
   - Policy: **Allow**, *Include → Emails →* your Gmail address
4. Copy the application's **Audience (AUD) tag** from its overview page.
5. Configure the Worker:
   ```bash
   npx wrangler secret put ACCESS_AUD        # the AUD tag
   npx wrangler secret put OWNER_EMAILS      # your Gmail; comma-separate several
   ```
   and set `ACCESS_TEAM_DOMAIN` in `wrangler.jsonc` to `https://<team>.cloudflareaccess.com`, then `npx wrangler deploy`.

Open `https://cdn.example.com/admin`, sign in with Google, then drag files in.

Only put `/admin` behind Access. Do **not** put `/api` behind it, because the CLI authenticates with SSH signatures and cannot complete a browser login.

## 5. Automatic deploys (optional)

`.github/workflows/release.yml` tags and releases every new `version` merged to `main`. To also deploy:

1. Create an API token (*My Profile → API Tokens → "Edit Cloudflare Workers" template*).
2. Add repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

Without them, the deploy step is skipped.

## Configuration reference

| Name | Where | Default | Purpose |
|---|---|---|---|
| `BUCKET` | `r2_buckets` | `cdn` | R2 bucket binding |
| `CACHE_MAX_AGE` | var | `3600` | `Cache-Control` max-age (seconds) for files |
| `SSH_NAMESPACE` | var | `cdn-upload` | Signature namespace (`ssh-keygen -n`) |
| `MAX_CLOCK_SKEW_SECONDS` | var | `300` | Allowed timestamp drift for signed requests |
| `ACCESS_TEAM_DOMAIN` | var | (empty) | `https://<team>.cloudflareaccess.com` |
| `OWNER_SSH_KEYS` | secret | (none) | `authorized_keys` lines allowed to upload |
| `OWNER_EMAILS` | secret | (none) | Google accounts allowed into `/admin` |
| `ACCESS_AUD` | secret | (none) | Access application AUD tag |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `503 SSH uploads are not configured` | Set `OWNER_SSH_KEYS` |
| `401 key is not authorized` | The key you sign with isn't in `OWNER_SSH_KEYS`; check `CDN_SSH_KEY` |
| `401 timestamp outside allowed window` | Your clock is off; sync it (`timedatectl set-ntp true`) |
| `401 only ssh-ed25519 keys are supported` | RSA/ECDSA keys aren't supported; create an ed25519 key |
| `/admin` shows `401 not signed in` | The Access application doesn't cover `/admin` on this hostname |
| `/admin` shows `403` | Your Google e-mail isn't in `OWNER_EMAILS` |
| Upload over ~100 MB fails | Workers request-body limit; see [SECURITY.md](SECURITY.md#limits) |
