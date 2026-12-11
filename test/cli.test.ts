/**
 * End-to-end: drive the real `scripts/cdn` bash client (which shells out to
 * ssh-keygen and curl) against the Worker wrapped in a local HTTP server.
 */
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, hasSshKeygen, makeEnv, makeKey } from "./helpers";

const run = promisify(execFile);
const CLI = resolve(__dirname, "../scripts/cdn");
const haveTools = hasSshKeygen() && process.platform !== "win32";

describe.skipIf(!haveTools)("cdn CLI (end to end)", () => {
  const owner = makeKey("cli@test");
  const env = makeEnv({ OWNER_SSH_KEYS: owner.authorizedKey });
  let server: Server;
  let base = "";

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const response = await call(env, new Request(`${base}${req.url}`, { method: req.method, headers, body }));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address() as { port: number };
    base = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(() => server.close());

  const cdn = (...args: string[]) =>
    run(CLI, args, { env: { ...process.env, CDN_URL: base, CDN_SSH_KEY: owner.file!, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } });

  it("uploads, lists and deletes, including unicode and spaces in names", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cdncli-"));
    const file = join(dir, "नमस्ते file.txt");
    writeFileSync(file, "from the cli\n");

    const put = JSON.parse((await cdn("put", file, "notes/")).stdout);
    expect(put.key).toBe("notes/नमस्ते file.txt");
    expect(put.size).toBe(13);

    const got = await run("curl", ["-fsS", put.url], { env: { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } });
    expect(got.stdout).toBe("from the cli\n");

    const ls = JSON.parse((await cdn("ls", "notes/")).stdout);
    expect(ls.files.map((f: { key: string }) => f.key)).toEqual(["notes/नमस्ते file.txt"]);

    expect((await cdn("rm", "notes/नमस्ते file.txt")).stdout).toContain("deleted");
    expect(env.BUCKET.store.size).toBe(0);
  });

  it("fails cleanly with an unauthorized key", async () => {
    const stranger = makeKey("stranger");
    const dir = mkdtempSync(join(tmpdir(), "cdncli-"));
    writeFileSync(join(dir, "x.txt"), "x");
    await expect(
      run(CLI, ["put", join(dir, "x.txt")], { env: { ...process.env, CDN_URL: base, CDN_SSH_KEY: stranger.file!, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } }),
    ).rejects.toMatchObject({ stdout: expect.stringContaining("not authorized") });
  });

  it("prints help without configuration", async () => {
    expect((await run(CLI, ["help"])).stdout).toContain("cdn put");
  });
});
