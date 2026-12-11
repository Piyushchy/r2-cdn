# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer](https://semver.org/).

## [1.0.0] - 2026-12-11

### Added
- Setup guide, API reference and security model in `docs/`.
- Full README with architecture overview.

## [0.4.0] - 2026-12-11

### Added
- Owner dashboard at `/admin` with drag-and-drop uploads, listing and deletion.
- Google sign-in through Cloudflare Access, with in-Worker JWT validation and an owner e-mail allow-list.

## [0.3.0] - 2026-12-11

### Added
- SSH-signed upload API (`/api/files`) using `ssh-keygen -Y sign` (SSHSIG, Ed25519).
- Body SHA-256 binding enforced by R2 checksums; timestamp window against replay.
- `scripts/cdn` client: `put`, `ls`, `rm`, `url`.

## [0.2.0] - 2026-12-11

### Added
- Public downloads from R2 with ETag, Range, conditional requests, CORS and edge caching.
- Key validation (no traversal, reserved prefixes).

## [0.1.0] - 2026-12-11

### Added
- Project scaffold: TypeScript Worker, Wrangler config, Vitest, CI and automated release tagging.
