import { LAYER_RANGES } from "../../../../convex/lib/graphicLayers";
import type { Picture } from "./canvas";
import { download } from "./download";
import type { Logos } from "./draw";
import { GraphicsError, stepper } from "./jobs";
import { reduce, sizeAt, wholeOf } from "./reduce";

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
  const bytes = await download(`/assets/logos/logo-mark-${version}-text.png`);
  const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  // Never cancelled: another drawing may be waiting for the same logo.
  return reduce(picture, wholeOf(picture), sizeAt(picture, LAYER_RANGES.logoSize.max / picture.width), null, stepper(() => false));
}
