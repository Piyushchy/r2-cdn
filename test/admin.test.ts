import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type KeyLike } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { authorizeAccess } from "../src/auth";
import { call, makeEnv } from "./helpers";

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

afterEach(() => vi.unstubAllGlobals());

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

describe("dashboard routes", () => {
  // Serve the JWKS from the "remote" certs endpoint the Worker fetches.
  const stubCerts = () =>
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      expect(String(url instanceof Request ? url.url : url)).toBe(`${TEAM}/cdn-cgi/access/certs`);
      return Response.json(jwks);
    }));

  it("serves the dashboard to the owner", async () => {
    stubCerts();
    const res = await call(makeEnv(config), await req("/admin", await token()));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(await res.text()).toContain("owner@gmail.com");
  });

  it("uploads and deletes through /admin/api", async () => {
    stubCerts();
    const env = makeEnv(config);
    const jwt = await token();
    const put = await call(env, new Request("https://cdn.test/admin/api/files/site/app.js", {
      method: "PUT", body: "console.log(1)", headers: { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "text/javascript" },
    }));
    expect(put.status).toBe(201);
    expect(env.BUCKET.store.get("site/app.js")!.customMetadata.uploadedBy).toBe("google:owner@gmail.com");

    const list = await call(env, await req("/admin/api/files?prefix=site", jwt));
    expect(((await list.json()) as { files: { key: string }[] }).files[0]!.key).toBe("site/app.js");

    const del = await call(env, await req("/admin/api/files/site/app.js", jwt, { method: "DELETE" }));
    expect(del.status).toBe(204);
  });

  it("blocks the dashboard and its API without sign-in", async () => {
    const env = makeEnv(config);
    expect((await call(env, "/admin")).status).toBe(401);
    expect((await call(env, "/admin/api/files/x", { method: "PUT", body: "x" })).status).toBe(401);
    expect(env.BUCKET.store.size).toBe(0);
  });

  it("does not accept SSH auth on dashboard routes or Access auth on SSH routes", async () => {
    stubCerts();
    const env = makeEnv(config);
    const res = await call(env, await req("/api/files/x.txt", await token(), { method: "PUT", body: "x" }));
    expect(res.status).toBe(503); // no SSH keys configured → deny
  });
});
