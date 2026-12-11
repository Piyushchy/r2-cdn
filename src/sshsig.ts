/**
 * Verifier for OpenSSH "SSHSIG" signatures, i.e. the output of
 *
 *     ssh-keygen -Y sign -n <namespace> -f ~/.ssh/id_ed25519
 *
 * Format reference: https://github.com/openssh/openssh-portable/blob/master/PROTOCOL.sshsig
 *
 * Only `ssh-ed25519` keys are supported: they are OpenSSH's default, and
 * Ed25519 verification is native to the Workers Web Crypto API, so no
 * third-party crypto code is needed.
 */

const MAGIC = new TextEncoder().encode("SSHSIG");
const SUPPORTED_HASHES = { sha256: "SHA-256", sha512: "SHA-512" } as const;

export interface SshPublicKey {
  type: "ssh-ed25519";
  /** Raw 32-byte Ed25519 public key. */
  raw: Uint8Array;
  /** Full SSH wire-format key blob (what appears base64-encoded in authorized_keys). */
  blob: Uint8Array;
  /** Comment from the authorized_keys line, used as the uploader's identity. */
  comment: string;
}

/** Thrown for anything malformed; callers turn it into a 401. */
export class SshSigError extends Error {}

/** Minimal reader for SSH wire-format (RFC 4251) values. */
class WireReader {
  private offset = 0;
  constructor(private readonly buf: Uint8Array) {}

  uint32(): number {
    if (this.offset + 4 > this.buf.length) throw new SshSigError("truncated data");
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.offset, 4).getUint32(0);
    this.offset += 4;
    return v;
  }

  bytes(n: number): Uint8Array {
    if (this.offset + n > this.buf.length) throw new SshSigError("truncated data");
    const out = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  /** A length-prefixed `string` in SSH terms (arbitrary bytes). */
  string(): Uint8Array {
    return this.bytes(this.uint32());
  }

  text(): string {
    return new TextDecoder().decode(this.string());
  }

  get done(): boolean {
    return this.offset === this.buf.length;
  }
}

/** Encode a length-prefixed SSH `string`. */
function wireString(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(data, 4);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function base64Decode(b64: string): Uint8Array {
  try {
    return Uint8Array.from(atob(b64.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  } catch {
    throw new SshSigError("invalid base64");
  }
}

/** Parse an Ed25519 public-key wire blob. */
function parseKeyBlob(blob: Uint8Array): Uint8Array {
  const r = new WireReader(blob);
  if (new TextDecoder().decode(r.string()) !== "ssh-ed25519") {
    throw new SshSigError("only ssh-ed25519 keys are supported");
  }
  const raw = r.string();
  if (raw.length !== 32 || !r.done) throw new SshSigError("malformed ssh-ed25519 key");
  return raw;
}

/**
 * Parse `authorized_keys`-style text. Blank lines, comments and non-Ed25519
 * keys are skipped rather than rejected so a pasted file "just works".
 */
export function parseAuthorizedKeys(text: string | undefined): SshPublicKey[] {
  const keys: SshPublicKey[] = [];
  for (const line of (text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [type, b64, ...rest] = trimmed.split(/\s+/);
    if (type !== "ssh-ed25519" || !b64) continue;
    try {
      const blob = base64Decode(b64);
      keys.push({ type, raw: parseKeyBlob(blob), blob, comment: rest.join(" ") || "ssh-key" });
    } catch {
      // Ignore unparsable lines; they simply grant nothing.
    }
  }
  return keys;
}

/**
 * Accept either the full armored block or just its base64 body (newlines
 * removed), which is what the `cdn` client puts in the Authorization header.
 */
export function decodeSignature(signature: string): Uint8Array {
  const body = signature
    .replace(/-----BEGIN SSH SIGNATURE-----/, "")
    .replace(/-----END SSH SIGNATURE-----/, "");
  return base64Decode(body);
}

type VerifyAlgorithm = { name: string; namedCurve?: string };

async function importEd25519(raw: Uint8Array): Promise<{ key: CryptoKey; algorithm: VerifyAlgorithm }> {
  // Standard name first; older Workers runtimes only know the NODE-ED25519 alias.
  try {
    const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    return { key, algorithm: { name: "Ed25519" } };
  } catch {
    const algorithm: VerifyAlgorithm = { name: "NODE-ED25519", namedCurve: "NODE-ED25519" };
    const key = await crypto.subtle.importKey("raw", raw, algorithm, false, ["verify"]);
    return { key, algorithm };
  }
}

export interface VerifyParams {
  /** Armored signature or its base64 body. */
  signature: string;
  /** The exact bytes that were signed. */
  message: Uint8Array;
  /** Namespace the signature must have been made for (prevents cross-protocol reuse). */
  namespace: string;
  /** Keys allowed to sign. */
  allowedKeys: SshPublicKey[];
}

/**
 * Verify an SSHSIG signature. Resolves to the matching allowed key, or throws
 * `SshSigError` describing why the signature was rejected.
 */
export async function verifySshSig(params: VerifyParams): Promise<SshPublicKey> {
  const r = new WireReader(decodeSignature(params.signature));

  if (!equalBytes(r.bytes(MAGIC.length), MAGIC)) throw new SshSigError("not an SSHSIG blob");
  if (r.uint32() !== 1) throw new SshSigError("unsupported SSHSIG version");

  const keyBlob = r.string();
  const namespace = r.text();
  const reserved = r.string();
  const hashName = r.text();
  const sigBlob = r.string();
  if (!r.done) throw new SshSigError("trailing data after signature");

  if (namespace !== params.namespace) throw new SshSigError("wrong signature namespace");
  if (!(hashName in SUPPORTED_HASHES)) throw new SshSigError("unsupported hash algorithm");

  // Identify the signer by exact key-blob match against the allow-list.
  const signer = params.allowedKeys.find((k) => equalBytes(k.blob, keyBlob));
  if (!signer) throw new SshSigError("key is not authorized");

  const sr = new WireReader(sigBlob);
  if (sr.text() !== "ssh-ed25519") throw new SshSigError("signature type mismatch");
  const rawSig = sr.string();
  if (rawSig.length !== 64 || !sr.done) throw new SshSigError("malformed ed25519 signature");

  // The signature covers a wrapper structure, not the message itself.
  const messageHash = new Uint8Array(
    await crypto.subtle.digest(SUPPORTED_HASHES[hashName as keyof typeof SUPPORTED_HASHES], params.message),
  );
  const signedData = concat(
    MAGIC,
    wireString(new TextEncoder().encode(namespace)),
    wireString(reserved),
    wireString(new TextEncoder().encode(hashName)),
    wireString(messageHash),
  );

  const { key, algorithm } = await importEd25519(signer.raw);
  const valid = await crypto.subtle.verify(algorithm, key, rawSig, signedData);
  if (!valid) throw new SshSigError("signature verification failed");
  return signer;
}
