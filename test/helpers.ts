/**
 * Test helpers: an environment backed by the in-memory bucket and a way to
 * invoke the Worker's fetch handler.
 */
import worker from "../src/index";
import type { Env } from "../src/env";
import { FakeR2, fakeCtx } from "./fake-r2";

/** Environment with a fresh fake bucket. */
export function makeEnv(overrides: Partial<Env> = {}): Env & { BUCKET: FakeR2 } {
  return {
    BUCKET: new FakeR2(),
    CACHE_MAX_AGE: "3600",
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
