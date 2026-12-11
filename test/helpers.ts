/**
 * Test helpers: real ed25519 keys, SSHSIG signatures produced by the real
 * `ssh-keygen` when available (falling back to an in-process signer with the
 * identical wire format), and a Worker invoker.
 */
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign as nodeSign, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import worker from "../src/index";
import type { Env } from "../src/env";
import { canonicalRequest } from "../src/auth";
import { FakeR2, fakeCtx } from "./fake-r2";

export const NAMESPACE = "cdn-upload";

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
const str = (d: Buffer | string) => {
  const b = Buffer.isBuffer(d) ? d : Buffer.from(d);
  return Buffer.concat([u32(b.length), b]);
};

export interface TestKey {
  privateKey: KeyObject;
  raw: Buffer;
  authorizedKey: string;
  /** Path to an OpenSSH private key file, when ssh-keygen is installed. */
  file?: string;
}

export function hasSshKeygen(): boolean {
  try {
    execFileSync("ssh-keygen", ["-?"], { stdio: "ignore" });
    return true;
  } catch (e) {
    // `ssh-keygen -?` exits non-zero but still proves the binary exists.
    return (e as { code?: string }).code !== "ENOENT";
  }
}

/** Create a key pair. Uses ssh-keygen when present so tests exercise the real tool. */
export function makeKey(comment = "test@host"): TestKey {
  if (hasSshKeygen()) {
    const dir = mkdtempSync(join(tmpdir(), "cdnkey-"));
    const file = join(dir, "id_ed25519");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", comment, "-f", file]);
    chmodSync(file, 0o600);
    const pub = execFileSync("ssh-keygen", ["-y", "-f", file]).toString().trim().split(" ").slice(0, 2).join(" ");
    const blob = Buffer.from(pub.split(" ")[1]!, "base64");
    return { privateKey: undefined as unknown as KeyObject, raw: blob.subarray(blob.length - 32), authorizedKey: `${pub} ${comment}`, file };
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const blob = Buffer.concat([str("ssh-ed25519"), str(raw)]);
  return { privateKey, raw, authorizedKey: `ssh-ed25519 ${blob.toString("base64")} ${comment}` };
}

/** Sign `message` exactly as `ssh-keygen -Y sign -n <ns>` would; returns the base64 body. */
export function sshSign(key: TestKey, message: string | Buffer, namespace = NAMESPACE): string {
  const msg = Buffer.isBuffer(message) ? message : Buffer.from(message);
  if (key.file) {
    const armored = execFileSync("ssh-keygen", ["-Y", "sign", "-q", "-n", namespace, "-f", key.file], { input: msg }).toString();
    return armored.split("\n").filter((l) => l && !l.startsWith("-----")).join("");
  }
  const hash = createHash("sha512").update(msg).digest();
  const signed = Buffer.concat([Buffer.from("SSHSIG"), str(namespace), str(""), str("sha512"), str(hash)]);
  const sig = nodeSign(null, signed, key.privateKey);
  const pubBlob = Buffer.concat([str("ssh-ed25519"), str(key.raw)]);
  const blob = Buffer.concat([
    Buffer.from("SSHSIG"), u32(1), str(pubBlob), str(namespace), str(""), str("sha512"),
    str(Buffer.concat([str("ssh-ed25519"), str(sig)])),
  ]);
  return blob.toString("base64");
}

export const sha256Hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Build a correctly signed API request. Overrides let tests tamper with any part. */
export function signedRequest(
  key: TestKey,
  method: string,
  pathAndQuery: string,
  body?: string,
  overrides: { timestamp?: number; sha256?: string; signPath?: string; namespace?: string } = {},
): Request {
  const ts = String(overrides.timestamp ?? Math.floor(Date.now() / 1000));
  const hash = overrides.sha256 ?? sha256Hex(body ?? "");
  const sig = sshSign(key, canonicalRequest(method, overrides.signPath ?? pathAndQuery, ts, hash), overrides.namespace);
  return new Request(`https://cdn.test${pathAndQuery}`, {
    method,
    body,
    headers: { Authorization: `SSHSIG ${sig}`, "X-CDN-Timestamp": ts, "X-Content-SHA256": hash },
  });
}

/** Environment with a fresh fake bucket. */
export function makeEnv(overrides: Partial<Env> = {}): Env & { BUCKET: FakeR2 } {
  return {
    BUCKET: new FakeR2(),
    CACHE_MAX_AGE: "3600",
    SSH_NAMESPACE: NAMESPACE,
    ...overrides,
  } as Env & { BUCKET: FakeR2 };
}

/** Invoke the Worker's fetch handler. */
export async function call(env: Env, request: Request | string, init?: RequestInit): Promise<Response> {
  const req = typeof request === "string" ? new Request(`https://cdn.test${request}`, init) : request;
  const ctx = fakeCtx();
  const res = await worker.fetch(req, env, ctx as unknown as ExecutionContext);
  await Promise.all(ctx.pending);
  return res;
}
