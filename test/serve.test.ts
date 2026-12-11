import { describe, expect, it } from "vitest";
import { call, makeEnv } from "./helpers";

async function seeded() {
  const env = makeEnv();
  await env.BUCKET.put("hello.txt", "hello world", { httpMetadata: { contentType: "text/plain" } });
  await env.BUCKET.put("img/logo.svg", "<svg/>", { httpMetadata: { contentType: "image/svg+xml" } });
  return env;
}

describe("public downloads", () => {
  it("serves a file with caching and CORS headers", async () => {
    const res = await call(await seeded(), "/hello.txt");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello world");
    expect(res.headers.get("Content-Type")).toBe("text/plain");
    expect(res.headers.get("Content-Length")).toBe("11");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=3600");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("ETag")).toMatch(/^"[0-9a-f]+"$/);
  });

  it("sandboxes served content so uploaded HTML/SVG cannot script this origin", async () => {
    const res = await call(await seeded(), "/img/logo.svg");
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("answers HEAD without a body", async () => {
    const res = await call(await seeded(), "/hello.txt", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Length")).toBe("11");
    expect(await res.text()).toBe("");
  });

  it("supports byte ranges (curl -C - / video seeking)", async () => {
    const res = await call(await seeded(), "/hello.txt", { headers: { Range: "bytes=6-" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toBe("bytes 6-10/11");
    expect(await res.text()).toBe("world");
  });

  it("returns 416 for unsatisfiable ranges", async () => {
    const res = await call(await seeded(), "/hello.txt", { headers: { Range: "bytes=50-60" } });
    expect(res.status).toBe(416);
  });

  it("returns 304 when the ETag matches", async () => {
    const env = await seeded();
    const etag = (await call(env, "/hello.txt")).headers.get("ETag")!;
    const res = await call(env, "/hello.txt", { headers: { "If-None-Match": etag } });
    expect(res.status).toBe(304);
  });

  it("forces a download with ?download", async () => {
    const res = await call(await seeded(), "/img/logo.svg?download");
    expect(res.headers.get("Content-Disposition")).toBe("attachment; filename*=UTF-8''logo.svg");
  });

  it("404s for missing files and 400s for bad keys", async () => {
    const env = await seeded();
    expect((await call(env, "/nope.txt")).status).toBe(404);
    expect((await call(env, "/a%2F..%2Fb")).status).toBe(400);
  });

  it("rejects writes on public paths", async () => {
    const res = await call(await seeded(), "/hello.txt", { method: "PUT", body: "x" });
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
  });

  it("handles CORS preflight", async () => {
    const res = await call(await seeded(), "/hello.txt", { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("GET");
  });

  it("serves usage text and a health check", async () => {
    const env = makeEnv();
    expect(await (await call(env, "/")).text()).toContain("curl");
    expect(await (await call(env, "/health")).text()).toBe("ok\n");
  });
});
