/**
 * In-memory stand-in for an R2 bucket, implementing just the parts of the
 * R2Bucket API this Worker uses (get with range/onlyIf, head, put with sha256,
 * delete, list). Lets the routing and HTTP semantics be tested in plain Node.
 */
import { createHash } from "node:crypto";

interface Stored {
  key: string;
  data: Uint8Array;
  etag: string;
  uploaded: Date;
  contentType?: string;
  customMetadata: Record<string, string>;
}

function toObject(s: Stored, body?: Uint8Array, range?: { offset: number; length: number }) {
  const base = {
    key: s.key,
    size: s.data.length,
    etag: s.etag,
    httpEtag: `"${s.etag}"`,
    uploaded: s.uploaded,
    httpMetadata: { contentType: s.contentType },
    customMetadata: s.customMetadata,
    range,
    writeHttpMetadata(h: Headers) {
      if (s.contentType) h.set("Content-Type", s.contentType);
    },
  };
  if (!body) return base;
  return { ...base, body: new Blob([body]).stream() };
}

async function readAll(value: ReadableStream | ArrayBuffer | Uint8Array | string | null): Promise<Uint8Array> {
  if (value === null) return new Uint8Array();
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof Uint8Array) return value;
  return new Uint8Array(await new Response(value).arrayBuffer());
}

export class FakeR2 {
  readonly store = new Map<string, Stored>();

  async head(key: string) {
    const s = this.store.get(key);
    return s ? toObject(s) : null;
  }

  async get(key: string, opts: { range?: Headers; onlyIf?: Headers } = {}) {
    const s = this.store.get(key);
    if (!s) return null;

    const inm = opts.onlyIf?.get("If-None-Match");
    if (inm && (inm === "*" || inm.split(",").map((t) => t.trim()).includes(`"${s.etag}"`))) {
      return toObject(s); // precondition failed → metadata only, no body
    }

    const rangeHeader = opts.range?.get("Range");
    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (!m) throw new Error("invalid range");
      const size = s.data.length;
      let start: number, end: number;
      if (m[1] === "") {
        start = Math.max(size - Number(m[2]), 0);
        end = size - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
      }
      if (start >= size || start > end) throw new Error("range not satisfiable");
      const length = end - start + 1;
      return toObject(s, s.data.subarray(start, end + 1), { offset: start, length });
    }
    return toObject(s, s.data);
  }

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | Uint8Array | string | null,
    opts: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>; sha256?: string } = {},
  ) {
    const data = await readAll(value);
    const sha = createHash("sha256").update(data).digest("hex");
    if (opts.sha256 && opts.sha256 !== sha) throw new Error("The SHA-256 checksum you specified did not match");
    const stored: Stored = {
      key,
      data,
      etag: createHash("md5").update(data).digest("hex"),
      uploaded: new Date(),
      contentType: opts.httpMetadata?.contentType,
      customMetadata: opts.customMetadata ?? {},
    };
    this.store.set(key, stored);
    return toObject(stored);
  }

  async delete(key: string) {
    this.store.delete(key);
  }

  async list(opts: { prefix?: string; cursor?: string; limit?: number } = {}) {
    const keys = [...this.store.keys()].filter((k) => !opts.prefix || k.startsWith(opts.prefix)).sort();
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const limit = opts.limit ?? 1000;
    const page = keys.slice(start, start + limit);
    const truncated = start + limit < keys.length;
    return {
      objects: page.map((k) => toObject(this.store.get(k)!)),
      truncated,
      cursor: truncated ? String(start + limit) : undefined,
      delimitedPrefixes: [],
    };
  }
}

/** ExecutionContext stub that just collects waitUntil promises. */
export function fakeCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException: () => {},
    props: {},
    pending,
  };
}
