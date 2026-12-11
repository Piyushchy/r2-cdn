import { describe, expect, it } from "vitest";
import { parseAuthorizedKeys, verifySshSig } from "../src/sshsig";
import { makeKey, NAMESPACE, sshSign } from "./helpers";

const enc = (s: string) => new TextEncoder().encode(s);

describe("parseAuthorizedKeys", () => {
  it("keeps ed25519 keys and skips comments, blanks and other key types", () => {
    const k = makeKey("me@laptop");
    const keys = parseAuthorizedKeys(`# my keys\n\n${k.authorizedKey}\nssh-rsa AAAAB3Nza... old\ngarbage`);
    expect(keys).toHaveLength(1);
    expect(keys[0]!.comment).toBe("me@laptop");
    expect(keys[0]!.raw).toHaveLength(32);
  });

  it("returns nothing for unset config", () => {
    expect(parseAuthorizedKeys(undefined)).toEqual([]);
  });
});

describe("verifySshSig", () => {
  const key = makeKey("owner");
  const allowedKeys = parseAuthorizedKeys(key.authorizedKey);

  it("accepts a valid signature (bare base64 or armored)", async () => {
    const sig = sshSign(key, "hello");
    await expect(verifySshSig({ signature: sig, message: enc("hello"), namespace: NAMESPACE, allowedKeys })).resolves.toMatchObject({ comment: "owner" });
    const armored = `-----BEGIN SSH SIGNATURE-----\n${sig.match(/.{1,70}/g)!.join("\n")}\n-----END SSH SIGNATURE-----\n`;
    await expect(verifySshSig({ signature: armored, message: enc("hello"), namespace: NAMESPACE, allowedKeys })).resolves.toBeTruthy();
  });

  it("rejects a modified message", async () => {
    const sig = sshSign(key, "hello");
    await expect(verifySshSig({ signature: sig, message: enc("hellO"), namespace: NAMESPACE, allowedKeys })).rejects.toThrow("verification failed");
  });

  it("rejects the wrong namespace", async () => {
    const sig = sshSign(key, "hello", "git");
    await expect(verifySshSig({ signature: sig, message: enc("hello"), namespace: NAMESPACE, allowedKeys })).rejects.toThrow("namespace");
  });

  it("rejects keys that are not on the allow-list", async () => {
    const stranger = makeKey("stranger");
    const sig = sshSign(stranger, "hello");
    await expect(verifySshSig({ signature: sig, message: enc("hello"), namespace: NAMESPACE, allowedKeys })).rejects.toThrow("not authorized");
  });

  it("rejects garbage", async () => {
    await expect(verifySshSig({ signature: "bm9wZQ==", message: enc("x"), namespace: NAMESPACE, allowedKeys })).rejects.toThrow();
    await expect(verifySshSig({ signature: "!!!", message: enc("x"), namespace: NAMESPACE, allowedKeys })).rejects.toThrow();
  });
});
