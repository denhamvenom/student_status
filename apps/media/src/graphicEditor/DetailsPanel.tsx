import type { ReactNode } from "react";
import type { GraphicAspect } from "../../../../convex/lib/mediaValidators";
import { chicagoDateString, chicagoMidnight } from "../../../../shared/chicago-time";
import { ChooserRow, EventList, failedWords, SponsorList } from "../compose/Choosers";
import { compose } from "../compose/copy";
import { centralWords } from "../myPosts";
import { graphics as copy } from "./copy";
import { postingDay, type Details } from "./fill";

const ASPECTS: readonly GraphicAspect[] = ["4:5", "1:1", "9:16"];

type Props = {
  details: Details;
  now: number;
  aspect: GraphicAspect;
  asksDate: boolean;
  open: "event" | "sponsor" | null;
  onOpen: (row: "event" | "sponsor" | null) => void;
  onChange: (change: Partial<Details>) => void;
  onAspect: (aspect: GraphicAspect) => void;
  children: ReactNode;
};

/** What the fields are filled from, and the size of the graphic. */
export function DetailsPanel({ details, now, aspect, asksDate, open, onOpen, onChange, onAspect, children }: Props) {
  return (
    <>
      <div className="np-rows">
        <ChooserRow row="event" label={compose.event} value={details.event?.name ?? compose.none} open={open === "event"} onOpen={on => onOpen(on ? "event" : null)} failed={failedWords.event}>
          <EventList chosen={details.event} onPick={event => { onChange({ event }); onOpen(null); }} />
        </ChooserRow>
        <ChooserRow row="sponsor" label={compose.sponsor} value={details.sponsor?.name ?? compose.none} open={open === "sponsor"} onOpen={on => onOpen(on ? "sponsor" : null)} failed={failedWords.sponsor}>
          <SponsorList chosen={details.sponsor} onPick={sponsor => { onChange({ sponsor }); onOpen(null); }} />
        </ChooserRow>
      </div>
      {asksDate ? (
        <div className="field gt-date">
          <label htmlFor="gt-date">{copy.postingDate}</label>
          <input id="gt-date" className="inp" type="date" min={chicagoDateString(now)} value={details.date} aria-describedby="gt-right-on" onChange={event => onChange({ date: event.target.value })} />
          <p id="gt-right-on" className="np-quiet" role="status">{compose.file.dayCount(centralWords(chicagoMidnight(postingDay(details.date, now)), now).date)}</p>
        </div>
      ) : null}
      <div className="gt-group">
        <span className="lbl">{copy.canvas}</span>
        <div className="seg gt-shapes" role="group" aria-label={copy.canvas}>
          {ASPECTS.map(id => <button key={id} type="button" aria-pressed={id === aspect} aria-label={copy.shapes[id]} title={copy.shapes[id]} onClick={() => onAspect(id)}>{id}</button>)}
        </div>
      </div>
      {children}
    </>
  );
}
