// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const manifest = JSON.parse(read("public/manifest.webmanifest").toString("utf8")) as {
  id: string; name: string; short_name: string; start_url: string; scope: string; display: string; theme_color: string; background_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[]; share_target: unknown;
};

/** Width and height from a PNG's header: an 8-byte signature, then the IHDR chunk. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = read(path);
  expect(bytes.subarray(0, 8).toString("hex"), `${path} is a PNG`).toBe("89504e470d0a1a0a");
  expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("manifest.webmanifest", () => {
  it("makes an installable, full-screen app scoped to the whole site, in the team purple", () => {
    expect(manifest).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone", theme_color: "#461D7C", background_color: "#461D7C", name: "Denham Venom · Venom Media", short_name: "Venom Media" });
  });

  it("lists 192 and 512 icons, plus a maskable 512, and each file is that size", () => {
    const wanted = [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]];
    expect(manifest.icons.map(icon => [icon.sizes, icon.purpose])).toEqual(wanted);
    for (const icon of manifest.icons) {
      const [width, height] = icon.sizes.split("x").map(Number);
      expect(icon.type).toBe("image/png");
      expect(pngSize(`public${icon.src}`), icon.src).toEqual({ width, height });
    }
  });

  // An installed app keeps what it was installed with for a long time, so this is compared as a whole. HEIC is listed so that it arrives and can be
  // spoken about: Android drops what is not listed without a word.
  it("takes files shared from other apps: photos and videos of these kinds, and nothing else of the share", () => {
    expect(manifest.share_target).toEqual({
      action: "/share", method: "POST", enctype: "multipart/form-data",
      params: { files: [{ name: "files", accept: ["image/jpeg", "image/png", "image/heic", "image/heif", "video/mp4", "video/quicktime"] }] },
    });
  });
});

describe("icons and page links", () => {
  it.each([
    ["public/icons/apple-touch-icon-180.png", 180],
    ["public/icons/favicon-32.png", 32],
  ])("%s is %i px square", (path, size) => {
    expect(pngSize(path)).toEqual({ width: size, height: size });
  });

  it("index.html links the manifest, the home-screen icon and the favicon that exist", () => {
    const html = read("index.html").toString("utf8");
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon-180.png"');
    expect(html).toContain('rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png"');
    expect(html).toContain('name="apple-mobile-web-app-title" content="Venom Media"');
    expect(html).toContain('name="apple-mobile-web-app-capable" content="yes"');
  });

  it("the offline page uses a stylesheet file, because the policy allows no inline style", () => {
    const html = read("public/offline.html").toString("utf8");
    expect(html).toContain('href="/offline.css"');
    expect(html).not.toMatch(/<style|style=|<script/);
  });
});
