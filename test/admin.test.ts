import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type KeyLike } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { authorizeAccess } from "../src/auth";
import { makeEnv } from "./helpers";

const TEAM = "https://piyush.cloudflareaccess.com";
const AUD = "test-aud-tag";
const config = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAILS: "Owner@Gmail.com, second@example.com" };

let privateKey: KeyLike;
let jwks: { keys: object[] };

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] };
});

/** Mint a token shaped like the one Cloudflare Access issues. */
function token(claims: { email?: string; aud?: string; iss?: string; exp?: string } = {}) {
  return new SignJWT({ email: claims.email ?? "owner@gmail.com" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(claims.iss ?? TEAM)
    .setAudience(claims.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(claims.exp ?? "5m")
    .sign(privateKey);
}

const req = async (path: string, jwt?: string, init: RequestInit = {}) =>
  new Request(`https://cdn.test${path}`, { ...init, headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {} });

describe("authorizeAccess", () => {
  const verify = (r: Request, overrides = {}) =>
    authorizeAccess(r, { ...makeEnv(), ...config, ...overrides }, createLocalJWKSet(jwks as never));

  it("accepts the owner (e-mail match is case-insensitive)", async () => {
    await expect(verify(await req("/admin", await token()))).resolves.toEqual({ ok: true, identity: "google:owner@gmail.com" });
  });

  it("rejects other Google accounts even with a valid token", async () => {
    await expect(verify(await req("/admin", await token({ email: "someone@gmail.com" })))).resolves.toMatchObject({ ok: false, status: 403 });
  });

  it.each([
    ["wrong audience", { aud: "other-app" }],
    ["wrong issuer", { iss: "https://evil.cloudflareaccess.com" }],
    ["expired", { exp: "-1m" }],
  ])("rejects tokens with %s", async (_name, claims) => {
    await expect(verify(await req("/admin", await token(claims)))).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("rejects requests that bypassed Access (no token)", async () => {
    await expect(verify(await req("/admin"))).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("denies everything when not configured", async () => {
    await expect(verify(await req("/admin", await token()), { OWNER_EMAILS: "" })).resolves.toMatchObject({ ok: false, status: 503 });
  });
});
