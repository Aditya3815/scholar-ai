import { describe, expect, it } from "vitest";
import { sha256Hex, sha256HexBytes } from "./hash";

describe("sha256HexBytes", () => {
  it("is the SHA-256 of the bytes, as lower-case hex (the known value for 'abc')", async () => {
    expect(await sha256HexBytes(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("gives the same answer for a buffer as for a text, and a different one for a file that differs by one byte", async () => {
    const a = new TextEncoder().encode("%PDF-1.7 same");
    expect(await sha256HexBytes(a.buffer as ArrayBuffer)).toBe(await sha256Hex("%PDF-1.7 same"));
    expect(await sha256HexBytes(new TextEncoder().encode("%PDF-1.7 samf"))).not.toBe(await sha256HexBytes(a));
  });
});
