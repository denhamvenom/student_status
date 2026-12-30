import { ConvexError } from "convex/values";
import { assetMessage } from "../../../../convex/lib/mediaLibrary";
import type { MediaAssetErrorCode } from "../../../../convex/lib/mediaValidators";
import type { GraphicsErrorCode } from "../graphics/jobs";

// Whether trying again can help. What is wrong with the file itself stays wrong, so then the way on is another file.

const HOPELESS_COPIES: readonly MediaAssetErrorCode[] = ["type_not_allowed", "too_large", "bad_header", "location_found"];
const HOPELESS_ANSWERS: ReadonlySet<unknown> = new Set([...HOPELESS_COPIES, "not_in_library", "asset_not_found"]);
const HOPELESS_PHOTOS: ReadonlySet<GraphicsErrorCode> = new Set(["file_too_large", "too_many_pixels", "bad_dimensions", "unreadable", "unsupported"]);
/** The server gives the sentence of a copy that failed, not its code. */
const HOPELESS_MESSAGES: ReadonlySet<string> = new Set(HOPELESS_COPIES.map(code => assetMessage("drive", code)));

/** The error of the picture engine without loading it: it says what it is by name. */
export const graphicsCode = (error: unknown) => (error instanceof Error && error.name === "GraphicsError" && "code" in error ? (error as { code: GraphicsErrorCode }).code : null);

const serverCode = (error: unknown): unknown => {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  return data && typeof data === "object" && "code" in data ? data.code : null;
};

export function canRetry(error: unknown): boolean {
  const code = graphicsCode(error);
  return code ? !HOPELESS_PHOTOS.has(code) : !HOPELESS_ANSWERS.has(serverCode(error));
}

export const copyCanRetry = (message: string | null) => message === null || !HOPELESS_MESSAGES.has(message);
