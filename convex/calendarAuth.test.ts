import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportPKCS8, generateKeyPair } from "jose";
import { googleServiceToken } from "./lib/googleAuth";
import { serviceToken } from "./lib/calendarAuth";
import { allowedAuthRedirect } from "./lib/authRedirect";
import { normalizeCalendarEvent } from "./lib/calendarNormalize";

describe("OAuth redirect allowlist", () => {
  const student = "https://students.example.test";
  const clock = "https://clock.example.test";
  const media = "https://media.example.test";
  const sites = { studentSite: student, timeclockSite: clock };
  it("accepts only configured entry paths", () => {
    expect(allowedAuthRedirect("/", sites)).toBe(`${student}/`);
    expect(allowedAuthRedirect(`${student}/invite-parent`, sites)).toBe(`${student}/invite-parent`);
    expect(allowedAuthRedirect("/invite-adult", sites)).toBe(`${student}/invite-adult`);
    expect(allowedAuthRedirect(`${student}/invite-adult`, sites)).toBe(`${student}/invite-adult`);
    expect(allowedAuthRedirect(`/connect?request=${"a".repeat(64)}`, sites)).toBe(`${student}/connect?request=${"a".repeat(64)}`);
    expect(allowedAuthRedirect(`${clock}/`, sites)).toBe(`${clock}/`);
  });
  it.each(["//evil.example/", "https://evil.example/", "https://clock.example.test.evil.example/", "javascript:alert(1)", "https://clock.example.test/admin", "https://clock.example.test/invite-adult", "https://clock.example.test@evil.example/", "https://clock.example.test/#fragment", "https://students.example.test/invite-adult#token=secret", "/invite-adult/", "/invite-adult-extra"])("rejects %s", value => {
    expect(() => allowedAuthRedirect(value, sites)).toThrow();
  });

  // Venom Media (IMPLEMENTATION.md section 3.4): the entry page only, no query, and unset means disabled.
  describe("Venom Media origin", () => {
    const withMedia = { ...sites, mediaSite: media };
    it.each([
      ["Media /", `${media}/`, withMedia, `${media}/`],
      ["Media / with a trailing-slash MEDIA_SITE_URL (normalized)", `${media}/`, { ...sites, mediaSite: `${media}/` }, `${media}/`],
      ["MEDIA_SITE_URL equal to the student origin leaves student paths unchanged", `${student}/invite-parent`, { ...sites, mediaSite: student }, `${student}/invite-parent`],
    ])("allows: %s", (_name, redirectTo, options, expected) => {
      expect(allowedAuthRedirect(redirectTo, options)).toBe(expected);
    });
    it.each([
      ["Media /?next=/x", `${media}/?next=/x`, withMedia],
      ["Media /settings", `${media}/settings`, withMedia],
      ["http: when Media is https:", "http://media.example.test/", withMedia],
      ["same host, different port", "https://media.example.test:8443/", withMedia],
      ["lookalike host", "https://media.example.test.evil.example/", withMedia],
      ["lookalike prefix host", "https://evilmedia.example.test/", withMedia],
      ["Media unset: Media origin rejected", `${media}/`, sites],
      ["MEDIA_SITE_URL equal to the student origin does not widen: /settings", `${student}/settings`, { ...sites, mediaSite: student }],
    ])("rejects: %s", (_name, redirectTo, options) => {
      expect(() => allowedAuthRedirect(redirectTo, options)).toThrow();
    });
    it.each([
      ["userinfo", "https://user:pass@media.example.test/"],
      ["fragment", "https://media.example.test/#x"],
      ["bare #", "https://media.example.test/#"],
      ["bare ?", "https://media.example.test/?"],
    ])("rejects a Media target with %s", (_name, redirectTo) => {
      expect(() => allowedAuthRedirect(redirectTo, withMedia)).toThrow();
    });
    it.each([
      ["the default port :443", "https://media.example.test:443/"],
      ["an uppercase host", "https://MEDIA.EXAMPLE.TEST/"],
    ])("accepts %s and returns the normalized address", (_name, redirectTo) => {
      expect(allowedAuthRedirect(redirectTo, withMedia)).toBe(`${media}/`);
    });
    it("accepts http only for localhost", () => {
      const local = { ...sites, mediaSite: "http://localhost:5175" };
      expect(allowedAuthRedirect("http://localhost:5175/", local)).toBe("http://localhost:5175/");
      expect(() => allowedAuthRedirect("http://localhost:5175/?next=/x", local)).toThrow();
      expect(() => allowedAuthRedirect("http://localhost:5176/", local)).toThrow();
    });
    describe("MEDIA_SITE_URL that is empty or unusable", () => {
      beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
      afterEach(() => vi.restoreAllMocks());
      it("treats an empty value as Media disabled, without a report", () => {
        expect(() => allowedAuthRedirect(`${media}/`, { ...sites, mediaSite: "" })).toThrow();
        expect(console.error).not.toHaveBeenCalled();
      });
      it.each([
        ["no scheme", "media.example.test"],
        ["spaces", "https://media example.test"],
        ["not an address", "not a url"],
        ["http on a host that is not localhost", "http://media.example.test"],
        ["a path", "https://media.example.test/app"],
        ["a query", "https://media.example.test/?a=1"],
        ["userinfo", "https://user@media.example.test"],
        ["another scheme", "ftp://media.example.test"],
      ])("%s: Student Status and Timeclock still work, Media is refused, and the value is never printed", (_name, mediaSite) => {
        const broken = { ...sites, mediaSite };
        expect(allowedAuthRedirect("/", broken)).toBe(`${student}/`);
        expect(allowedAuthRedirect(`${clock}/`, broken)).toBe(`${clock}/`);
        expect(() => allowedAuthRedirect(`${media}/`, broken)).toThrow();
        expect(console.error).toHaveBeenCalledTimes(1);
        const printed = vi.mocked(console.error).mock.calls.flat().join(" ");
        expect(printed).toContain("MEDIA_SITE_URL");
        expect(printed).not.toContain(mediaSite);
      });
      it("does not even read MEDIA_SITE_URL when the target belongs to another app", () => {
        allowedAuthRedirect("/", { ...sites, mediaSite: "not a url" });
        expect(console.error).not.toHaveBeenCalled();
      });
    });
    it("keeps Student Status and Timeclock behavior when Media is set", () => {
      expect(allowedAuthRedirect(`${clock}/`, withMedia)).toBe(`${clock}/`);
      expect(allowedAuthRedirect("/invite-adult", withMedia)).toBe(`${student}/invite-adult`);
      expect(() => allowedAuthRedirect(`${clock}/admin`, withMedia)).toThrow();
    });
  });
});

describe("calendar normalization", () => {
  it("preserves recurring instance identity and distinct DST offsets", () => {
    const event = normalizeCalendarEvent({ id: "instance-1", recurringEventId: "series", originalStartTime: { dateTime: "2026-11-01T01:30:00-05:00" }, start: { dateTime: "2026-11-01T01:30:00-05:00" }, end: { dateTime: "2026-11-01T01:30:00-06:00" }, status: "confirmed" }, 100, 1);
    expect(event).toMatchObject({ sourceKey: "instance-1", recurringEventId: "series", scheduledStart: Date.parse("2026-11-01T01:30:00-05:00"), scheduledEnd: Date.parse("2026-11-01T01:30:00-06:00") });
  });
  it("keeps all-day exclusive end as dates", () => {
    expect(normalizeCalendarEvent({ id: "all-day", start: { date: "2026-10-12" }, end: { date: "2026-10-13" } }, 100, 1)).toMatchObject({ allDay: true, allDayStartDate: "2026-10-12", allDayEndDate: "2026-10-13" });
  });
  it("accepts a cancellation tombstone without a schedule", () => {
    expect(normalizeCalendarEvent({ id: "instance-1", status: "cancelled" }, 100, 2)).toMatchObject({ sourceKey: "instance-1", cancelled: true });
  });
  it("rejects an active event with no valid window so sync cannot reconcile it away", () => {
    expect(normalizeCalendarEvent({ id: "instance-1", status: "confirmed", start: { dateTime: "invalid" }, end: { dateTime: "invalid" } }, 100, 2)).toBeNull();
  });
});

describe("service account key stored on one line", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("works through both the shared Google token and the Calendar token when line breaks are written as backslash-n", async () => {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true });
    const pem = await exportPKCS8(privateKey);
    const oneLine = pem.trim().replace(/\n/g, "\\n");
    expect(oneLine).toContain("\\n");
    expect(oneLine).not.toContain("\n");
    const scopes: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      scopes.push(JSON.parse(Buffer.from(new URLSearchParams(String(init?.body)).get("assertion")!.split(".")[1], "base64url").toString()).scope);
      return new Response(JSON.stringify({ access_token: "synthetic-token" }), { status: 200 });
    }));
    expect(await googleServiceToken("sa@synthetic.invalid", oneLine, "scope-a")).toBe("synthetic-token");
    expect(await serviceToken("sa@synthetic.invalid", oneLine)).toBe("synthetic-token");
    expect(scopes).toEqual(["scope-a", "https://www.googleapis.com/auth/calendar.readonly"]);
    await expect(googleServiceToken("sa@synthetic.invalid", "not a key", "s")).rejects.toThrow();
  });
});
