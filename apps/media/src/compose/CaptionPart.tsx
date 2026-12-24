import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { CAPTION_FIELDS, hasVisibleText, type CaptionField } from "../../../../convex/lib/mediaFields";
import { MAX_POST_TAGS } from "../../../../convex/lib/mediaPost";
import type { PostPlatform } from "../../../../convex/lib/mediaValidators";
import { ChipField, InsertField, type ChipFieldHandle } from "../ChipField";
import { directory } from "../copy";
import { ScreenBoundary } from "../ScreenBoundary";
import { counts, missingRows, valuesFor, type MissingRow } from "./checks";
import { compose as copy } from "./copy";
import { OrgList, useOrgs, type Org } from "./orgs";
import { platformsOf, replaceInBoth, type PostTag, type Words } from "./post";
import type { Session } from "./session";

/** The words about a student come only from templates: here they are typed (contract, decision 6). */
const FIELDS = CAPTION_FIELDS.filter(field => !field.startsWith("student."));

export const tagFrom = (org: Org): PostTag => ({ orgId: org._id, name: org.name, handle: org.instagramHandle, page: org.facebookPageName, inPhoto: false });

/** What the "@" in a text finds. It has its own arrow keys, worked from the text box, where the focus stays. */
function Mentions({ query, active, setFound, tags, onPick }: { query: string; active: number; setFound: (orgs: Org[]) => void; tags: readonly PostTag[]; onPick: (org: Org) => void }) {
  const orgs = useOrgs(query)?.slice(0, 8);
  useEffect(() => { setFound(orgs ?? []); });
  const at = Math.min(active, Math.max((orgs?.length ?? 1) - 1, 0));
  return (
    <div className="np-mentions card">
      <p className="sr" role="status">{orgs?.[at] ? copy.tagChoice(orgs[at].name, at + 1, orgs.length) : ""}</p>
      <OrgList id="np-mentions" label={copy.tagResults} orgs={orgs} chosen={new Set(tags.map(tag => tag.orgId))} empty={copy.noMatches} onPick={onPick} active={at} />
    </div>
  );
}

type TextProps = { id: string; label: string; value: string; platforms: readonly PostPlatform[]; words: Words; now: number; session: Session; onChange: (text: string) => void };

function TextBox({ id, label, value, platforms, words, now, session, onChange }: TextProps) {
  const box = useRef<ChipFieldHandle>(null);
  const [query, setQuery] = useState<string | null>(null);
  /** The "@…" the list was closed on, so it stays closed until that changes. */
  const [closedOn, setClosedOn] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const found = useRef<Org[]>([]);
  const open = query !== null && query !== closedOn;

  function onMention(next: string | null) {
    if (next === query) return;
    setQuery(next);
    setActive(0);
    if (next === null) setClosedOn(null);
  }

  function pick(org: Org) {
    // An organization without a handle is written by name.
    box.current?.finishMention(org.instagramHandle ? `@${org.instagramHandle}` : org.name);
    const { tags } = session.store.getState().words;
    if (!tags.some(tag => tag.orgId === org._id) && tags.length < MAX_POST_TAGS) session.update({ tags: [...tags, tagFrom(org)] });
    setQuery(null);
  }

  function onKey(event: KeyboardEvent): boolean {
    if (!open) return false;
    const last = found.current.length - 1;
    switch (event.key) {
      case "ArrowDown": setActive(at => (at >= last ? 0 : at + 1)); return true;
      case "ArrowUp": setActive(at => (at <= 0 ? Math.max(last, 0) : at - 1)); return true;
      case "Escape": setClosedOn(query); return true;
      case "Enter": case "Tab": { const org = found.current[Math.min(active, last)]; if (org) pick(org); return org !== undefined; }
      default: return false;
    }
  }

  const values = valuesFor(words, now);
  const limits = new Map(platforms.flatMap(platform => counts(value, platform, values)).map(count => [count.words, count]));
  return (
    <div className="np-text" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setQuery(null); }}>
      <div className="fhead"><span id={`${id}-label`} className="lbl">{label}</span><InsertField target={label} fields={FIELDS} onPick={field => box.current?.insert(field)} /></div>
      <div className="np-box">
        <ChipField id={id} labelId={`${id}-label`} initial={value} value={value} placeholder={copy.captionPlaceholder} onChange={onChange} onMention={onMention} onKey={onKey} ref={box} />
        {open ? (
          <ScreenBoundary message={directory.loadFailed}>
            <Mentions query={query} active={active} setFound={orgs => { found.current = orgs; }} tags={words.tags} onPick={pick} />
          </ScreenBoundary>
        ) : null}
      </div>
      <p className="np-counts" role="status">{[...limits.values()].map(count => <span key={count.words} className={count.over ? "np-over" : undefined}>{count.words}</span>)}</p>
    </div>
  );
}

function Typed({ row, onAdd }: { row: Extract<MissingRow, { kind: "typed" }>; onAdd: (typed: string) => void }) {
  const [typed, setTyped] = useState("");
  const id = `np-typed-${row.field.replace(".", "-")}`;
  return (
    <form className="np-typed" onSubmit={event => { event.preventDefault(); if (typed.trim()) onAdd(typed); }}>
      <label className="sr" htmlFor={id}>{copy.missing.typedLabel[row.field]}</label>
      <input id={id} className="inp" value={typed} onChange={event => setTyped(event.target.value)} placeholder={`${copy.missing.typedLabel[row.field]}…`} autoComplete="off" maxLength={80} />
      <button type="submit" className="btn" aria-disabled={!typed.trim()}>{copy.missing.add}</button>
    </form>
  );
}

type Choose = (row: "event" | "sponsor") => void;

/** Everything the texts still miss, each with the way to put it right. */
function Missing({ words, now, session, onChoose }: { words: Words; now: number; session: Session; onChoose: Choose }) {
  const rows = missingRows(words, now);
  if (rows.length === 0) return null;
  const replace = (field: CaptionField, typed: string) => session.update(replaceInBoth(session.store.getState().words, field, typed));
  const fix = (row: MissingRow) => {
    switch (row.kind) {
      case "event": return <button type="button" className="btn sm" onClick={() => onChoose("event")}>{copy.missing.chooseEvent}</button>;
      case "sponsor": return <button type="button" className="btn sm" onClick={() => onChoose("sponsor")}>{copy.missing.chooseSponsor}</button>;
      case "typed": return <Typed row={row} onAdd={typed => replace(row.field, typed)} />;
      case "absent": return <button type="button" className="btn sm" onClick={() => replace(row.field, "")}>{copy.missing.takeOut}</button>;
      default: { const unreachable: never = row; throw new Error(`Unknown row: ${String(unreachable)}`); }
    }
  };
  return (
    <ul id="np-missing" className="np-missing" aria-label={copy.missing.heading}>
      {rows.map(row => <li key={row.words}><span>{row.words}</span>{fix(row)}</li>)}
    </ul>
  );
}

export function CaptionPart({ words, now, session, onChoose }: { words: Words; now: number; session: Session; onChoose: Choose }) {
  if (words.type === "story") return <p className="np-quiet">{hasVisibleText(words.caption) || hasVisibleText(words.facebookCaption ?? "") ? copy.storyKeepsCaption : copy.storyNoCaption}</p>;
  const platforms = platformsOf(words);
  const own = words.facebookCaption !== null;
  return (
    <section className="np-caption">
      <TextBox id="np-caption" label={copy.caption} value={words.caption} platforms={own ? ["instagram"] : platforms.length > 0 ? platforms : ["instagram"]} words={words} now={now} session={session} onChange={caption => session.update({ caption })} />
      {words.facebookCaption !== null && words.facebook ? (
        <TextBox id="np-facebook" label={copy.facebookText} value={words.facebookCaption} platforms={["facebook"]} words={words} now={now} session={session} onChange={facebookCaption => session.update({ facebookCaption })} />
      ) : null}
      <Missing words={words} now={now} session={session} onChoose={onChoose} />
    </section>
  );
}
