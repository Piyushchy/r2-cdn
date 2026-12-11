import { describe, expect, it } from "vitest";
import { EMPTY_SHA256 } from "../src/http";
import { call, makeEnv, makeKey, sha256Hex, signedRequest } from "./helpers";

const owner = makeKey("piyush@laptop");
const env = () => makeEnv({ OWNER_SSH_KEYS: owner.authorizedKey });

describe("SSH-signed API", () => {
  it("uploads, lists, downloads and deletes a file", async () => {
    const e = env();
    const put = await call(e, signedRequest(owner, "PUT", "/api/files/docs/a%20b.txt", "payload"));
    expect(put.status).toBe(201);
    const info = (await put.json()) as { key: string; size: number; url: string; contentType: string };
    expect(info).toMatchObject({ key: "docs/a b.txt", size: 7, url: "https://cdn.test/docs/a%20b.txt" });
    expect(info.contentType).toMatch(/^text\/plain/);
    expect(e.BUCKET.store.get("docs/a b.txt")!.customMetadata.uploadedBy).toBe("ssh:piyush@laptop");

    expect(await (await call(e, "/docs/a%20b.txt")).text()).toBe("payload");

    const list = await call(e, signedRequest(owner, "GET", "/api/files?prefix=docs%2F"));
    expect(((await list.json()) as { files: unknown[] }).files).toHaveLength(1);

    const del = await call(e, signedRequest(owner, "DELETE", "/api/files/docs/a%20b.txt"));
    expect(del.status).toBe(204);
    expect((await call(e, "/docs/a%20b.txt")).status).toBe(404);
    expect((await call(e, signedRequest(owner, "DELETE", "/api/files/docs/a%20b.txt"))).status).toBe(404);
  });

  it("rejects unsigned requests", async () => {
    const res = await call(env(), "/api/files/x.txt", { method: "PUT", body: "x" });
    expect(res.status).toBe(401);
  });

  it("rejects a body that does not match the signed hash", async () => {
    const e = env();
    const res = await call(e, signedRequest(owner, "PUT", "/api/files/x.txt", "evil", { sha256: sha256Hex("good") }));
    expect(res.status).toBe(400);
    expect(e.BUCKET.store.size).toBe(0);
  });

  it("rejects a signature made for a different path", async () => {
    const res = await call(env(), signedRequest(owner, "PUT", "/api/files/x.txt", "x", { signPath: "/api/files/y.txt" }));
    expect(res.status).toBe(401);
  });

  it("rejects stale timestamps (replay window)", async () => {
    const old = Math.floor(Date.now() / 1000) - 3600;
    const res = await call(env(), signedRequest(owner, "PUT", "/api/files/x.txt", "x", { timestamp: old }));
    expect(res.status).toBe(401);
    expect(await res.text()).toContain("timestamp");
  });

  it("rejects signatures from unknown keys", async () => {
    const res = await call(env(), signedRequest(makeKey("intruder"), "PUT", "/api/files/x.txt", "x"));
    expect(res.status).toBe(401);
  });

  it("rejects a body on non-PUT requests", async () => {
    const res = await call(env(), signedRequest(owner, "DELETE", "/api/files/x.txt", undefined, { sha256: sha256Hex("x") }));
    expect(res.status).toBe(400);
  });

  it("refuses everything when no keys are configured (deny by default)", async () => {
    const res = await call(makeEnv(), signedRequest(owner, "GET", "/api/files"));
    expect(res.status).toBe(503);
  });

  it("rejects reserved or invalid keys", async () => {
    const res = await call(env(), signedRequest(owner, "PUT", "/api/files/admin/x", "x"));
    expect(res.status).toBe(400);
  });

  it("uses the empty-body hash constant", () => {
    expect(sha256Hex("")).toBe(EMPTY_SHA256);
  });
});
