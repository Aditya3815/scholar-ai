import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isKnownPath } from "./known-path";

/** The static headers (apps/web/public/_headers) as Cloudflare applies them: every rule whose pattern matches the path adds its headers, and a header named twice has its values joined with ", ". */
function headersFor(path: string): Record<string, string> {
  const rules: { pattern: RegExp; lines: string[] }[] = [];
  for (const raw of readFileSync(fileURLToPath(new URL("../../public/_headers", import.meta.url)), "utf8").split("\n")) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) rules.push({ pattern: new RegExp(`^${raw.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`), lines: [] });
    else rules.at(-1)!.lines.push(raw.trim());
  }
  const out: Record<string, string> = {};
  for (const r of rules) {
    if (!r.pattern.test(path)) continue;
    for (const l of r.lines) {
      const i = l.indexOf(":");
      const k = l.slice(0, i).trim().toLowerCase();
      const v = l.slice(i + 1).trim();
      out[k] = out[k] ? `${out[k]}, ${v}` : v;
    }
  }
  return out;
}

const TOKEN = "A".repeat(43);

describe("the page a shared audit report opens (/s/a/<token>)", () => {
  const h = headersFor(`/s/a/${TOKEN}`);
  it("is not indexed and not kept", () => {
    expect(h["x-robots-tag"]).toBe("noindex, nofollow");
    expect(h["cache-control"]).toBe("no-store");
  });
  it("never sends its address on: of the policies it is given, the last (the one a browser uses) is no-referrer", () => {
    expect(h["referrer-policy"]!.split(",").map((s) => s.trim()).at(-1)).toBe("no-referrer");
  });
  it("keeps the app's strict content policy and cannot be framed", () => {
    expect(h["content-security-policy"]).toContain("default-src 'self'");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"]).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(h["x-frame-options"]).toBe("DENY");
  });
  it("is a path the app draws, and a different path of the same shape is not", () => {
    expect(isKnownPath(`/s/a/${TOKEN}`)).toBe(true);
    expect(isKnownPath(`/s/a/${TOKEN.slice(1)}`)).toBe(false);
    expect(isKnownPath("/s/a")).toBe(false);
  });
});
