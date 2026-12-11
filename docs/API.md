# HTTP API

## Public

| Method | Path | Notes |
|---|---|---|
| `GET`, `HEAD` | `/<key>` | Download. Supports `Range`, `If-None-Match`, `If-Modified-Since`. Add `?download` to force `Content-Disposition: attachment`. |
| `OPTIONS` | `/<key>` | CORS preflight |
| `GET` | `/health` | `ok` |

Keys are URL paths: percent-encode each segment and keep `/` as the separator. The first segment cannot be `admin`, `api` or `health`. Empty, `.` and `..` segments are rejected.

```bash
curl -fLO  https://cdn.example.com/fonts/Inter.woff2          # save with remote name
curl -fL -C - -o big.iso https://cdn.example.com/isos/big.iso  # resume
curl -fsI  https://cdn.example.com/img/logo.png                # headers only
```

## Signed API (SSH key)

| Method | Path | Body | Response |
|---|---|---|---|
| `PUT` | `/api/files/<key>` | file bytes | `201` + file info JSON |
| `DELETE` | `/api/files/<key>` | (none) | `204`, or `404` |
| `GET` | `/api/files?prefix=&cursor=&limit=` | (none) | `{ files: [...], cursor? }` |

Each request carries three headers:

```
Authorization:    SSHSIG <base64 of the signature blob, armor lines removed>
X-CDN-Timestamp:  <unix seconds>
X-Content-SHA256: <lower-case hex SHA-256 of the body; hash of "" when there is no body>
```

The signed message is these four fields joined by `\n` with no trailing newline:

```
METHOD
/path?query          (exactly as sent on the wire, still percent-encoded)
TIMESTAMP
SHA256
```

signed with namespace `cdn-upload`:

```bash
printf '%s\n%s\n%s\n%s' PUT /api/files/a.txt 1765400000 "$hash" \
  | ssh-keygen -Y sign -q -n cdn-upload -f ~/.ssh/id_ed25519
```

`scripts/cdn` implements this. `canonicalRequest()` in `src/auth.ts` is the server side. If you change one, change the other.

## Dashboard API (Google via Access)

Same as the signed API, under `/admin/api/files`, authenticated by the `Cf-Access-Jwt-Assertion` header that Cloudflare Access adds after Google login. Body hashes are not required here.

## File info

```json
{
  "key": "img/logo.png",
  "size": 1234,
  "etag": "9b2cf535f27731c974343645a3985328",
  "uploaded": "2026-12-11T04:30:00.000Z",
  "contentType": "image/png",
  "url": "https://cdn.example.com/img/logo.png"
}
```

## Errors

Always JSON: `{ "error": "message" }` with a meaningful status (`400`, `401`, `403`, `404`, `405`, `416`, `503`).
