// @vitest-environment node
import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, headersFile } from "./headers";

const sample = "https://sample-animal-123.convex.cloud";

describe("pinned Content Security Policy", () => {
  const policy = contentSecurityPolicy({ convexUrl: sample });
  const directive = (name: string) => policy.split("; ").find(part => part.startsWith(`${name} `));

  it("allows exactly the one deployment host for data, with no wildcard", () => {
    expect(directive("connect-src")).toBe("connect-src 'self' https://sample-animal-123.convex.cloud wss://sample-animal-123.convex.cloud https://sample-animal-123.convex.site");
    expect(directive("img-src")).toBe("img-src 'self' data: blob: https://sample-animal-123.convex.cloud");
    expect(directive("media-src")).toBe("media-src 'self' blob: https://sample-animal-123.convex.cloud");
    expect(policy).not.toContain("*");
  });

  it("keeps scripts and workers to this origin, with no blob: workers", () => {
    expect(directive("script-src")).toBe("script-src 'self'");
    expect(directive("worker-src")).toBe("worker-src 'self'");
    expect(directive("frame-ancestors")).toBe("frame-ancestors 'none'");
  });

  it("adds the R2 host to connect-src and media-src only when one is given", () => {
    const withR2 = contentSecurityPolicy({ convexUrl: sample, r2Host: "https://0123abcd.r2.cloudflarestorage.com" });
    const parts = withR2.split("; ");
    expect(parts.filter(part => part.includes("r2.cloudflarestorage.com")).map(part => part.split(" ")[0]).sort()).toEqual(["connect-src", "media-src"]);
    expect(policy).not.toContain("r2.cloudflarestorage.com");
  });

  it.each([
    ["an embedded line break and a second header", "https://sample-animal-123.convex.cloud\nX-Evil: 1"],
    ["an embedded carriage return", "https://sample-animal-123.convex.cloud\r\nSet-Cookie: a=b"],
    ["a script-src directive", "https://sample-animal-123.convex.cloud; script-src *"],
    ["a directive without spaces", "https://sample-animal-123.convex.cloud;script-src"],
    ["a port", "https://sample-animal-123.convex.cloud:8443"],
    ["the default port", "https://sample-animal-123.convex.cloud:443"],
    ["an extra name level", "https://a.b.convex.cloud"],
    ["a path", "https://sample-animal-123.convex.cloud/x"],
    ["a query", "https://sample-animal-123.convex.cloud/?a=1"],
    ["userinfo", "https://user@sample-animal-123.convex.cloud"],
  ])("refuses a Convex address with %s", (_name, convexUrl) => {
    expect(() => contentSecurityPolicy({ convexUrl })).toThrow("VITE_CONVEX_URL");
  });

  it.each([
    ["a line break", "https://0123abcd.r2.cloudflarestorage.com\nX-Evil: 1"],
    ["a semicolon", "https://0123abcd.r2.cloudflarestorage.com;script-src"],
    ["a semicolon and spaces", "https://0123abcd.r2.cloudflarestorage.com; script-src *"],
    ["a port", "https://0123abcd.r2.cloudflarestorage.com:8443"],
    ["a bucket name before the account (virtual-host style)", "https://bucket.0123abcd.r2.cloudflarestorage.com"],
  ])("refuses an R2 host with %s", (_name, r2Host) => {
    expect(() => contentSecurityPolicy({ convexUrl: sample, r2Host })).toThrow("MEDIA_R2_HOST");
  });

  it("normalizes an uppercase host or a trailing slash instead of refusing it", () => {
    const expected = contentSecurityPolicy({ convexUrl: sample });
    expect(contentSecurityPolicy({ convexUrl: "HTTPS://Sample-Animal-123.CONVEX.CLOUD/" })).toBe(expected);
    expect(contentSecurityPolicy({ convexUrl: `  ${sample}\n` })).toBe(expected);
    expect(contentSecurityPolicy({ convexUrl: sample, r2Host: "https://0123ABCD.R2.cloudflarestorage.com/" })).toBe(contentSecurityPolicy({ convexUrl: sample, r2Host: "https://0123abcd.r2.cloudflarestorage.com" }));
  });

  it.each([
    [undefined],
    [""],
    ["http://sample-animal-123.convex.cloud"],
    ["https://sample-animal-123.convex.cloud.evil.example"],
    ["https://evil.example/https://sample-animal-123.convex.cloud"],
    ["https://sample-animal-123.convex.site"],
    ["https://*.convex.cloud"],
  ])("refuses to build for the address %s", convexUrl => {
    expect(() => contentSecurityPolicy({ convexUrl })).toThrow("VITE_CONVEX_URL");
  });

  it("refuses an R2 host that is not an R2 account host", () => {
    expect(() => contentSecurityPolicy({ convexUrl: sample, r2Host: "https://evil.example" })).toThrow("MEDIA_R2_HOST");
    expect(() => contentSecurityPolicy({ convexUrl: sample, r2Host: "https://*.r2.cloudflarestorage.com" })).toThrow("MEDIA_R2_HOST");
  });

  it("writes the headers every response needs", () => {
    const file = headersFile({ convexUrl: sample });
    expect(file).toContain("Referrer-Policy: no-referrer");
    expect(file).toContain("X-Frame-Options: DENY");
    expect(file).toContain("X-Content-Type-Options: nosniff");
    expect(file).toContain("Cross-Origin-Opener-Policy: same-origin");
    expect(file).toContain(`Content-Security-Policy: ${policy}`);
  });

  it("serves /sw.js with no-cache, and nothing else with a cache rule", () => {
    const file = headersFile({ convexUrl: sample });
    const blocks = file.split(/\n(?=\/)/).map(block => block.trim().split("\n").map(line => line.trim()));
    expect(blocks.find(block => block[0] === "/sw.js")).toEqual(["/sw.js", "Cache-Control: no-cache"]);
    expect(blocks.filter(block => block.some(line => line.startsWith("Cache-Control"))).map(block => block[0])).toEqual(["/sw.js"]);
  });
});
