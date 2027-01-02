import { useCallback, useMemo, useState } from "react";
import { useAction } from "convex/react";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Logo } from "../components";
import { compose as composeCopy } from "../compose/copy";
import { createVideoAddresses, useVideo, type VideoAddresses } from "../compose/video";
import { failures, loading, review as copy } from "../copy";
import { centralWords } from "../myPosts";
import { fileLabel, platformWords, whenWords, type ReviewDetail } from "./logic";

// What was sent: the words for each platform and the pictures as they will be posted, from the copy kept at sending, never from the post as it reads now.

type Item = ReviewDetail["items"][number];

function Player({ videos, assetId, name, start }: { videos: VideoAddresses; assetId: Id<"mediaAssets">; name: string; start: number }) {
  const video = useVideo(videos, assetId);
  // The Play button is gone once pressed, so the player takes its focus. The callback stays the same, so it happens once.
  const takeFocus = useCallback((element: HTMLVideoElement | null) => element?.focus({ preventScroll: true }), []);
  if (video.status === "failed") return <span className="np-frame-off"><span role="alert">{copy.videoOff}</span><button type="button" className="btn sm" onClick={video.tryAgain}>{failures.tryAgain}</button></span>;
  if (video.status === "loading") return <span className="np-frame-off" role="status">{loading}</span>;
  return <video key={video.url} ref={takeFocus} src={`${video.url}#t=${Math.max(start / 1000, 0.01).toFixed(2)}`} controls autoPlay playsInline aria-label={name} onError={video.onError} />;
}

function Frame({ item, videos, mine }: { item: Item; videos: VideoAddresses; mine: boolean }) {
  const [playing, setPlaying] = useState(false);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const { file, picture, preview } = item;
  if (!file) return <span className="np-frame-off">{mine ? copy.ownMissingFile : copy.missingFile}</span>;
  const name = fileLabel(file);
  if (file.kind === "video") {
    if (playing) return <Player videos={videos} assetId={item.assetId} name={name} start={item.coverMs ?? 0} />;
    return (
      <>
        {preview && preview.url !== brokenUrl ? <img src={preview.url} alt="" onError={() => setBrokenUrl(preview.url)} /> : null}
        <button type="button" className="btn rv-play" aria-label={copy.playNamed(name)} onClick={() => setPlaying(true)}><Play aria-hidden="true" strokeWidth={1.75} />{copy.playVideo}</button>
      </>
    );
  }
  return picture && picture.url !== brokenUrl ? <img src={picture.url} alt={name} onError={() => setBrokenUrl(picture.url)} /> : <span className="np-frame-off">{copy.photoOff}</span>;
}

/** A Reel and a Story are tall. A Post takes the shape of its first photo or video, within what Instagram shows. */
function shapeOf(detail: ReviewDetail): number {
  if (detail.type !== "post") return 9 / 16;
  const first = detail.items.at(0);
  const size = first?.picture ?? first?.file;
  return size?.width && size.height ? Math.min(Math.max(size.width / size.height, 4 / 5), 1.91) : 4 / 5;
}

function Files({ detail, videos }: { detail: ReviewDetail; videos: VideoAddresses }) {
  const [slide, setSlide] = useState(0);
  const count = detail.items.length;
  const at = Math.min(slide, Math.max(count - 1, 0));
  const item = detail.items.at(at);
  if (!item) return null;
  return (
    <>
      <div className="np-frame-box rv-frame" style={{ aspectRatio: shapeOf(detail) }}>
        <Frame key={`${at} ${item.assetId}`} item={item} videos={videos} mine={detail.mine} />
        {detail.type === "story" && detail.tags.length > 0 ? <div className="np-stickers">{detail.tags.map(tag => <span key={tag.orgId}>{tag.name}</span>)}</div> : null}
      </div>
      {count > 1 ? (
        <div className="np-carousel">
          <button type="button" className="btn iconbtn" aria-label={copy.previousFile} aria-disabled={at === 0} onClick={() => setSlide(Math.max(at - 1, 0))}><ChevronLeft aria-hidden="true" strokeWidth={1.75} /></button>
          <span role="status">{copy.filePlace(at + 1, count)}</span>
          <button type="button" className="btn iconbtn" aria-label={copy.nextFile} aria-disabled={at === count - 1} onClick={() => setSlide(Math.min(at + 1, count - 1))}><ChevronRight aria-hidden="true" strokeWidth={1.75} /></button>
        </div>
      ) : null}
      {item.file ? (
        <p className="rv-file">
          <span>{fileLabel(item.file)}</span>
          {item.usable ? null : <span className="rv-flag">{copy.notReady}</span>}
          {item.notInDrive ? <span className="rv-flag">{copy.notInDrive}</span> : null}
        </p>
      ) : null}
    </>
  );
}

/** The line that says this is what was sent, and the post as it will look on each platform. */
export function KeptPreview({ detail, now }: { detail: ReviewDetail; now: number }) {
  const getAddress = useAction(api.media.posts.videoPreview);
  const videos = useMemo(() => createVideoAddresses(assetId => getAddress({ postId: detail.id, assetId }), Date.now), [getAddress, detail.id]);
  const [wanted, setWanted] = useState<ReviewDetail["platforms"][number]>("instagram");
  const platform = detail.platforms.includes(wanted) ? wanted : detail.platforms.at(0) ?? "instagram";
  const words = platform === "instagram" ? detail.instagramText : detail.facebookText;
  const account = composeCopy.account[platform];
  const sent = whenWords(detail.submittedAt, now);
  return (
    <section className="rv-kept" aria-label={copy.preview}>
      <p className="rv-sent">{detail.mine ? copy.sentByYou(sent) : copy.sentBy(detail.authorName, sent)}</p>
      {detail.platforms.length > 1 ? (
        <div className="seg" role="group" aria-label={copy.platformsLabel}>
          {detail.platforms.map(option => <button key={option} type="button" aria-pressed={option === platform} onClick={() => setWanted(option)}>{copy.platforms[option]}</button>)}
        </div>
      ) : null}
      <article className="np-post" aria-label={composeCopy.previewOf[platform]}>
        <div className="np-account"><span className="np-face" aria-hidden="true"><Logo /></span><strong>{account}</strong></div>
        <Files detail={detail} videos={videos} />
        <p className="np-words">
          {detail.type === "story" ? <span className="muted">{copy.storyNoCaption}</span>
            : words ? <>{platform === "instagram" ? <strong>{account} </strong> : null}{words}</>
            : <span className="muted">{copy.noCaption}</span>}
        </p>
      </article>
    </section>
  );
}

export function KeptDetails({ detail, now }: { detail: ReviewDetail; now: number }) {
  const rows: Array<[string, string]> = [
    [copy.typeLabel, copy.types[detail.type]],
    [copy.platformsLabel, platformWords(detail.platforms)],
    [copy.plannedLabel, detail.plannedAt === null ? copy.noDate : whenWords(detail.plannedAt, now)],
  ];
  if (detail.event) rows.push([copy.eventLabel, `${detail.event.name} · ${centralWords(detail.event.startsAt, now).date}`]);
  if (detail.tags.length > 0) rows.push([copy.tagsLabel, detail.tags.map(tag => (tag.inPhoto ? copy.inPhoto(tag.name) : tag.name)).join(", ")]);
  return (
    <dl className="rv-details">
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

export function History({ decisions, now }: { decisions: ReviewDetail["decisions"]; now: number }) {
  if (decisions.length === 0) return null;
  return (
    <section className="rv-history" aria-label={copy.historyLabel}>
      <h3>{copy.historyLabel}</h3>
      <ul>
        {decisions.map((row, place) => (
          <li key={`${place} ${row.at}`}>
            <span>{copy.decidedBy(copy.decisions[row.decision], row.byName, whenWords(row.at, now))}</span>
            {row.note ? <span className="rv-note">{row.note}</span> : null}
            {row.selfApprovalReason ? <span className="rv-note">{copy.reasonGiven(row.selfApprovalReason)}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
