import { LAYER_RANGES } from "../../../../convex/lib/graphicLayers";
import { drawPart, release, type Picture } from "./canvas";
import type { Logos } from "./draw";
import { GraphicsError } from "./jobs";

type Version = keyof Logos;
const loading = new Map<Version, Promise<Picture>>();

/** The team's marks, kept at the largest size a layer can have: the files are 3,533 pixels wide. */
export async function loadLogos(versions: readonly Version[]): Promise<Logos> {
  const logos: Logos = {};
  await Promise.all(versions.map(async version => {
    const started = loading.get(version) ?? loadLogo(version);
    loading.set(version, started);
    try { logos[version] = await started; } catch (error) {
      loading.delete(version);
      throw new GraphicsError("assets_failed", `${version} logo`, { cause: error });
    }
  }));
  return logos;
}

async function loadLogo(version: Version): Promise<Picture> {
  const response = await fetch(`/assets/logos/logo-mark-${version}-text.png`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  let picture: Picture = await createImageBitmap(await response.blob());
  const width = LAYER_RANGES.logoSize.max;
  while (picture.width > width) {
    const next: number = Math.max(width, Math.ceil(picture.width / 2));
    const smaller = drawPart(picture, { x: 0, y: 0, width: picture.width, height: picture.height }, next, Math.round((picture.height * next) / picture.width), null);
    release(picture);
    picture = smaller;
  }
  return picture;
}
