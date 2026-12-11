import { describe, expect, it } from "vitest";
import { encodeKey, parseKey } from "../src/keys";

describe("parseKey", () => {
  it.each(["a.txt", "img/2026/logo.png", "fonts/Inter%20Var.woff2", "%E0%A4%A8%E0%A4%AE%E0%A4%B8%E0%A5%8D%E0%A4%A4%E0%A5%87.txt"])(
    "accepts %s",
    (raw) => expect(parseKey(raw).ok).toBe(true),
  );

  it("decodes percent-encoding", () => {
    expect(parseKey("a%20b/c.txt")).toEqual({ ok: true, key: "a b/c.txt" });
  });

  it.each([
    ["", "empty"],
    ["a//b", "empty segment"],
    ["a/../b", "traversal"],
    ["./a", "dot segment"],
    ["%2e%2e/secret", "encoded traversal"],
    ["a%00b", "NUL byte"],
    ["a%5Cb", "backslash"],
    ["admin/x", "reserved prefix"],
    ["API/x", "reserved prefix (case-insensitive)"],
    ["health", "reserved route"],
    ["%E0%A4", "broken percent-encoding"],
    ["x".repeat(1025), "too long"],
  ])("rejects %j (%s)", (raw) => expect(parseKey(raw).ok).toBe(false));
});

describe("encodeKey", () => {
  it("round-trips through parseKey", () => {
    const key = "docs/Résumé (final) #2.pdf";
    expect(parseKey(encodeKey(key))).toEqual({ ok: true, key });
  });
});
