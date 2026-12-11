import { describe, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";

const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;
const get = (path: string) => worker.fetch(new Request(`https://cdn.test${path}`), {} as Env, ctx);

describe("smoke", () => {
  it("responds to /health", async () => {
    const res = await get("/health");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok\n");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("explains usage at the root", async () => {
    expect(await (await get("/")).text()).toContain("curl");
  });
});
