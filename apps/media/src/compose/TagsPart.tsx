import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "convex/react";
import { Check, Tag, UserRound, X } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { MAX_POST_TAGS } from "../../../../convex/lib/mediaPost";
import { directory } from "../copy";
import { ScreenBoundary } from "../ScreenBoundary";
import { tagFrom } from "./CaptionPart";
import { compose as copy } from "./copy";
import { OrgList, useOrgs, type Org } from "./orgs";
import { canTagInPhoto, type PostTag, type Words } from "./post";
import type { PostFile } from "./files";
import type { Session } from "./session";

// Who is tagged: chips, and one search for name, handle, Page and team number.

/**
 * A reopened post knows only the names of its tags. Their handles and Pages come from the Directory, by searching for each name. A tag that isn't
 * found keeps its name.
 */
function useTagDetails(tags: readonly PostTag[], session: Session) {
  const unknown = tags.filter(tag => tag.handle === undefined).map(tag => `${tag.orgId} ${tag.name}`).join("\n");
  const queries = useMemo(() => Object.fromEntries((unknown ? unknown.split("\n") : []).map(line => {
    const at = line.indexOf(" ");
    return [line.slice(0, at), { query: api.media.directory.search, args: { text: line.slice(at + 1) } }];
  })), [unknown]);
  const found = useQueries(queries) as Record<string, Org[] | Error | undefined>;
  useEffect(() => {
    const now = session.store.getState().words.tags;
    const next = now.map(tag => {
      const answer = tag.handle === undefined ? found[tag.orgId] : undefined;
      if (!answer) return tag;
      const org = answer instanceof Error ? undefined : answer.find(row => row._id === tag.orgId);
      return { ...tag, handle: org?.instagramHandle ?? null, page: org?.facebookPageName ?? null };
    });
    if (next.some((tag, at) => tag !== now[at])) session.update({ tags: next });
  }, [found, session]);
}

function Search({ tags, onPick, onClose }: { tags: readonly PostTag[]; onPick: (org: Org) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const orgs = useOrgs(text);
  const box = useRef<HTMLInputElement>(null);
  // The whole search comes into view, not only its box: the bar at the bottom would hide the results.
  useEffect(() => { box.current?.focus({ preventScroll: true }); box.current?.parentElement?.scrollIntoView({ block: "center" }); }, []);
  return (
    <div className="np-tag-search" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <input ref={box} className="inp" type="search" aria-label={copy.tagSearch} placeholder={copy.tagPlaceholder} autoComplete="off" autoCapitalize="none" maxLength={100} value={text} onChange={event => setText(event.target.value)} />
      <OrgList id="np-tag-results" label={copy.tagResults} orgs={orgs} chosen={new Set(tags.map(tag => tag.orgId))} empty={text.trim() ? copy.noMatches : directory.empty} onPick={onPick} />
    </div>
  );
}

export function TagsPart({ words, files, session, say }: { words: Words; files: readonly PostFile[]; session: Session; say: (text: string) => void }) {
  const { tags, type } = words;
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const inPhoto = canTagInPhoto(type, files);
  useTagDetails(tags, session);

  const change = (orgId: PostTag["orgId"], next: Partial<PostTag>) => session.update({ tags: tags.map(tag => (tag.orgId === orgId ? { ...tag, ...next } : tag)) });
  const remove = (orgId: PostTag["orgId"]) => { session.update({ tags: tags.filter(tag => tag.orgId !== orgId) }); if (!open) opener.current?.focus(); };
  function toggle(org: Org) {
    if (tags.some(tag => tag.orgId === org._id)) remove(org._id);
    else if (tags.length >= MAX_POST_TAGS) say(copy.tagLimit(MAX_POST_TAGS));
    else session.update({ tags: [...tags, tagFrom(org)] });
  }

  return (
    <section className="np-part">
      <h2 className="np-head">{copy.tags}</h2>
      {tags.length > 0 ? (
        <ul className="np-chips" aria-label={copy.tags}>
          {tags.map(tag => (
            <li key={tag.orgId} className="np-chip">
              <span className="np-chip-name" title={tag.name}>{tag.handle ? `@${tag.handle}` : tag.name}</span>
              {inPhoto ? <button type="button" className="np-chip-photo" aria-pressed={tag.inPhoto} aria-label={copy.inPhotoFor(tag.name)} onClick={() => change(tag.orgId, { inPhoto: !tag.inPhoto })}>{tag.inPhoto ? <Check aria-hidden="true" strokeWidth={2.5} /> : <UserRound aria-hidden="true" strokeWidth={2} />}{copy.inPhoto}</button> : null}
              <button type="button" className="np-chip-x" aria-label={copy.removeTag(tag.name)} title={copy.removeTag(tag.name)} onClick={() => remove(tag.orgId)}><X aria-hidden="true" strokeWidth={2} /></button>
            </li>
          ))}
        </ul>
      ) : null}
      <button ref={opener} type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}><Tag aria-hidden="true" strokeWidth={1.75} />{copy.tag}</button>
      {open ? <ScreenBoundary message={directory.loadFailed}><Search tags={tags} onPick={toggle} onClose={() => { setOpen(false); opener.current?.focus(); }} /></ScreenBoundary> : null}
    </section>
  );
}
