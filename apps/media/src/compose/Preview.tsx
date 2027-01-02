import { useState } from "react";
import { ChevronLeft, ChevronRight, UserRound } from "lucide-react";
import { hasVisibleText } from "../../../../convex/lib/mediaFields";
import { pictureTargetFor } from "../../../../convex/lib/mediaPost";
import type { PostPlatform } from "../../../../convex/lib/mediaValidators";
import { Logo } from "../components";
import { previewPieces, tagsOutsideText, valuesFor } from "./checks";
import { compose as copy } from "./copy";
import { coverOf, stageOf, type PostFile } from "./files";
import { canTagInPhoto, platformsOf, type Words } from "./post";
import { useVideo, type VideoAddresses } from "./video";

// The post as people will see it, for one platform at a time.

function VideoFrame({ file, reel, videos }: { file: PostFile; reel: boolean; videos: VideoAddresses }) {
  const video = useVideo(videos, file.assetId!);
  if (video.status === "failed") return <span className="np-frame-off"><span>{copy.videoOff}</span><button type="button" className="btn sm" onClick={video.tryAgain}>{copy.file.tryAgain}</button></span>;
  if (video.status === "loading") return null;
  const start = reel ? (coverOf(file) ?? 0) : 0;
  return <video key={start} src={`${video.url}#t=${Math.max(start / 1000, 0.01).toFixed(2)}`} controls playsInline preload="metadata" aria-label={copy.videoFor(file.name || copy.file.unnamed)} onError={video.onError} />;
}

/** The shape of the frame: low while there is nothing to show, a Reel and a Story are tall, a Post takes the shape of its first photo, which is known before its picture is made. */
function frameShape(words: Words, first: PostFile | undefined): number {
  if (!first) return 16 / 9;
  if (words.type !== "post") return 9 / 16;
  const size = first?.pictures.ig_feed ?? first?.asset;
  return size?.width && size.height ? Math.min(Math.max(size.width / size.height, 4 / 5), 1.91) : 4 / 5;
}

type Props = { words: Words; files: readonly PostFile[]; now: number; videos: VideoAddresses };

function Card({ platform, words, files, now, videos }: Props & { platform: PostPlatform }) {
  const [slide, setSlide] = useState(0);
  /** Read out when the person changes the picture, and not when pictures arrive. */
  const [said, setSaid] = useState("");
  const { type, tags } = words;
  const stages = files.map(file => stageOf(file, type).at);
  const nothingYet = stages.includes("adding") ? copy.block.adding : stages.includes("preparing") ? copy.block.preparing : copy.noMedia;
  const ready = files.filter(file => stageOf(file, type).at === "ready");
  const at = Math.min(slide, Math.max(ready.length - 1, 0));
  const file = ready.at(at);
  const picture = file?.pictures[pictureTargetFor(type)];
  const show = (place: number) => { setSlide(place); setSaid(copy.picturePlace(place + 1, ready.length)); };
  const raw = platform === "facebook" && words.facebookCaption !== null && hasVisibleText(words.facebookCaption) ? words.facebookCaption : words.caption;
  const pieces = type === "story" ? [] : previewPieces(raw.trim(), platform, tags, valuesFor(words, now));
  const marked = canTagInPhoto(type, files) ? tags.filter(tag => tag.inPhoto) : [];
  const account = copy.account[platform];
  return (
    <article className="np-post" aria-label={copy.previewOf[platform]}>
      <div className="np-account"><span className="np-face" aria-hidden="true"><Logo /></span><strong>{account}</strong></div>
      <div className={type === "post" || files.length === 0 ? "np-frame-box" : "np-frame-box np-tall"} style={{ aspectRatio: frameShape(words, files.at(0)) }}>
        {!file ? <span className="np-frame-off">{nothingYet}</span>
          : file.kind === "video" ? <VideoFrame key={file.key} file={file} reel={type === "reel"} videos={videos} />
          : <img src={picture?.url} alt={file.name || copy.file.unnamed} />}
        {type === "story" && tags.length > 0 ? <div className="np-stickers">{tags.map(tag => <span key={tag.orgId}>{tag.handle ? `@${tag.handle}` : tag.name}</span>)}</div> : null}
        {marked.length > 0 && file?.kind === "image" ? <span className="np-marked"><UserRound aria-hidden="true" strokeWidth={2} />{marked.map(tag => (platform === "instagram" && tag.handle ? `@${tag.handle}` : tag.page ?? tag.name)).join(", ")}</span> : null}
      </div>
      {ready.length > 1 ? (
        <div className="np-carousel">
          <button type="button" className="btn iconbtn" aria-label={copy.previousPicture} aria-disabled={at === 0} onClick={() => show(Math.max(at - 1, 0))}><ChevronLeft aria-hidden="true" strokeWidth={1.75} /></button>
          <span className="np-dots" aria-hidden="true">{ready.map((item, place) => <i key={item.key} className={place === at ? "on" : undefined} />)}</span>
          <span className="sr" role="status">{said}</span>
          <button type="button" className="btn iconbtn" aria-label={copy.nextPicture} aria-disabled={at === ready.length - 1} onClick={() => show(Math.min(at + 1, ready.length - 1))}><ChevronRight aria-hidden="true" strokeWidth={1.75} /></button>
        </div>
      ) : null}
      {type === "story" ? null : (
        <p className="np-words">
          {platform === "instagram" && pieces.length > 0 ? <strong>{account} </strong> : null}
          {pieces.length === 0 ? <span className="muted">{copy.noCaption}</span> : pieces.map((piece, place) => (piece.kind === "text" ? piece.text : <span key={place} className={piece.kind === "mention" ? "np-mention" : "np-gap"}>{piece.text}</span>))}
          {platform === "facebook" ? tagsOutsideText(raw, tags).map(tag => <span key={tag.orgId} className="np-mention"> {tag.page ?? tag.name}</span>) : null}
        </p>
      )}
    </article>
  );
}

export function Preview(props: Props) {
  const platforms = platformsOf(props.words);
  const [wanted, setWanted] = useState<PostPlatform>("instagram");
  const platform = platforms.includes(wanted) ? wanted : platforms.at(0) ?? "instagram";
  return (
    <section className="np-preview" aria-labelledby="np-preview-head">
      <div className="np-preview-top">
        <h2 id="np-preview-head" className="np-head">{copy.preview}</h2>
        {platforms.length > 1 ? (
          <div className="seg" role="group" aria-label={copy.preview}>
            {platforms.map(option => <button key={option} type="button" aria-pressed={option === platform} onClick={() => setWanted(option)}>{copy[option]}</button>)}
          </div>
        ) : <span className="muted">{copy[platform]}</span>}
      </div>
      <Card key={platform} {...props} platform={platform} />
    </section>
  );
}
