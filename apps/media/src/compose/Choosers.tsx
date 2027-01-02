import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQueries, useQuery, type RequestForQueries } from "convex/react";
import { Check, ChevronDown } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { splitCaption } from "../../../../convex/lib/mediaFields";
import { directory, fieldNames, loading, templates as templateCopy } from "../copy";
import { centralWords } from "../myPosts";
import { ScreenBoundary } from "../ScreenBoundary";
import { compose as copy } from "./copy";
import { OrgList, useOrgs } from "./orgs";
import type { CaptionTemplate, PostEvent, PostSponsor } from "./post";

// Event, Template and Sponsor: hairline rows that open a list in place. A list that can't load fails alone; the words above stay.

export type ChooserId = "event" | "template" | "sponsor";

type RowProps = { row: ChooserId; label: string; value: string; open: boolean; onOpen: (open: boolean) => void; failed: string; children: ReactNode };

export function ChooserRow({ row, label, value, open, onOpen, failed, children }: RowProps) {
  const panel = useId();
  const top = useRef<HTMLButtonElement>(null);
  /** Esc closes this list and nothing else: not what is around it, and not the words in its search box. */
  function close(event: KeyboardEvent) {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    onOpen(false);
    top.current?.focus();
  }
  return (
    <div className="np-row" onKeyDown={close}>
      <button ref={top} id={`np-${row}`} type="button" className="np-row-top" aria-expanded={open} aria-controls={panel} onClick={() => onOpen(!open)}>
        <span className="np-row-name">{label}</span>
        <span className="np-row-value">{value}</span>
        <ChevronDown aria-hidden="true" strokeWidth={1.75} />
      </button>
      <div id={panel} hidden={!open} className="np-row-panel">{open ? <ScreenBoundary message={failed}>{children}</ScreenBoundary> : null}</div>
    </div>
  );
}

function Option({ on, title, note, onPick }: { on: boolean; title: string; note?: string; onPick: () => void }) {
  return (
    <li>
      <button type="button" className="np-option" aria-pressed={on} onClick={onPick}>
        <span className="np-option-main"><strong>{title}</strong>{note ? <small>{note}</small> : null}</span>
        {on ? <Check aria-hidden="true" strokeWidth={2.5} /> : null}
      </button>
    </li>
  );
}

/** More than a screenful can be searched. */
const SEARCH_FROM = 8;

const eventWhen = (event: Pick<PostEvent, "startsAt" | "allDay">, now: number) => {
  const { date, time } = centralWords(event.startsAt, now);
  return event.allDay ? date : `${date}, ${time}`;
};

export function EventList({ chosen, onPick }: { chosen: PostEvent | null; onPick: (event: PostEvent | null) => void }) {
  // The query takes the time as an argument; one that moved would ask again and again.
  const [now] = useState(() => Date.now());
  const [text, setText] = useState("");
  const events = useQuery(api.media.events.forMedia, { now });
  if (!events) return <p className="np-quiet" role="status">{loading}</p>;
  const wanted = text.trim().toLowerCase();
  const nearest = [...events].sort((a, b) => Math.abs(a.startsAt - now) - Math.abs(b.startsAt - now)).filter(event => `${event.name} ${event.destination}`.toLowerCase().includes(wanted));
  return (
    <>
      {events.length > SEARCH_FROM ? <input className="inp" type="search" aria-label={copy.eventSearch} placeholder={copy.search} autoComplete="off" value={text} onChange={event => setText(event.target.value)} /> : null}
      <ul className="np-options" aria-label={copy.event}>
        {wanted ? null : <Option on={chosen === null} title={copy.none} onPick={() => onPick(null)} />}
        {nearest.map(event => (
          <Option
            key={event._id} on={chosen?.eventId === event._id} title={event.name} note={eventWhen(event, now)}
            onPick={() => onPick({ eventId: event._id, name: event.name, startsAt: event.startsAt, destination: event.destination, locationType: event.locationType, allDay: event.allDay })}
          />
        ))}
      </ul>
      {nearest.length === 0 ? <p className="np-quiet" role="status">{events.length === 0 ? copy.noEvents : copy.noMatches}</p> : null}
    </>
  );
}

/** The template's text in one line, with its fields by name. */
const inOneLine = (text: string) => splitCaption(text).map(piece => (piece.kind === "field" ? fieldNames[piece.field] : piece.text)).join("").replace(/\s+/g, " ");

export function TemplateList({ chosen, onPick }: { chosen: string | null; onPick: (template: CaptionTemplate | null) => void }) {
  const templates = useQuery(api.media.templates.list, {});
  if (!templates) return <p className="np-quiet" role="status">{loading}</p>;
  if (templates.length === 0) return <p className="np-quiet">{copy.noTemplates}</p>;
  return (
    <ul className="np-options" aria-label={copy.template}>
      <Option on={chosen === null} title={copy.none} onPick={() => onPick(null)} />
      {templates.map(template => <Option key={template._id} on={chosen === template._id} title={template.name} note={inOneLine(template.body)} onPick={() => onPick(template)} />)}
    </ul>
  );
}

/** The name of the post's template. A name that can't load is left out: `useQueries` hands an error back instead of throwing it over the words. */
export function useTemplateName(templateId: Id<"captionTemplates"> | null): string {
  const query = useMemo((): RequestForQueries => (templateId ? { template: { query: api.media.templates.get, args: { templateId } } } : {}), [templateId]);
  const { template } = useQueries(query) as { template?: CaptionTemplate | null | Error };
  return template && !(template instanceof Error) ? template.name : copy.none;
}

export function SponsorList({ chosen, onPick }: { chosen: PostSponsor | null; onPick: (sponsor: PostSponsor | null) => void }) {
  const [text, setText] = useState("");
  const orgs = useOrgs(text, "sponsors");
  return (
    <>
      <input className="inp" type="search" aria-label={copy.sponsorSearch} placeholder={copy.search} autoComplete="off" maxLength={100} value={text} onChange={event => setText(event.target.value)} />
      {chosen ? <ul className="np-options" aria-label={copy.sponsor}><Option on={false} title={copy.none} onPick={() => onPick(null)} /></ul> : null}
      <OrgList id="np-sponsors" label={copy.sponsor} orgs={orgs} chosen={new Set(chosen ? [chosen.orgId] : [])} empty={text.trim() ? copy.noMatches : copy.noSponsors} onPick={org => onPick({ orgId: org._id, name: org.name })} />
    </>
  );
}

export const failedWords: Record<ChooserId, string> = { event: copy.eventsFailed, template: templateCopy.loadFailed, sponsor: directory.loadFailed };
