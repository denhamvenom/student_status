import { Check } from "lucide-react";
import { compose as copy } from "./copy";
import { plannedOf, type Words } from "./post";
import type { Session } from "./session";

// Where the post goes, and the date and time its author asks for.

/** What the time box starts at when only a date was picked. */
const USUAL_TIME = "09:00";

export function WherePart({ words, session }: { words: Words; session: Session }) {
  const planned = plannedOf(words);
  const platform = (key: "instagram" | "facebook") => (
    <button type="button" className="np-platform" aria-pressed={words[key]} onClick={() => session.update({ [key]: !words[key] })}>
      <span className="np-tick" aria-hidden="true">{words[key] ? <Check strokeWidth={3} /> : null}</span>{copy[key]}
    </button>
  );
  return (
    <>
      <section id="np-platforms" className="np-part">
        <h2 className="np-head">{copy.platforms}</h2>
        {words.type === "story" ? <p className="np-quiet">{copy.storyInstagram}</p> : <div className="np-platforms" role="group" aria-label={copy.platforms}>{platform("instagram")}{platform("facebook")}</div>}
      </section>
      <section id="np-when" className="np-part">
        <h2 className="np-head">{copy.when.heading}</h2>
        <div className="np-when">
          <label className="field" htmlFor="np-date">{copy.when.date}
            <input id="np-date" className="inp" type="date" value={words.date} {...(planned.status === "unfinished" && planned.missing === "time" ? {} : { "data-fix": true })} onChange={event => { const date = event.target.value; session.update({ date, time: date && !words.time ? USUAL_TIME : words.time }); }} />
          </label>
          <label className="field" htmlFor="np-time">{copy.when.time}
            <input id="np-time" className="inp" type="time" value={words.time} data-fix onChange={event => session.update({ time: event.target.value })} />
          </label>
          {words.date || words.time ? <button type="button" className="btn" aria-label={copy.when.clearBoth} onClick={() => { session.update({ date: "", time: "" }); document.getElementById("np-date")?.focus(); }}>{copy.when.clear}</button> : null}
        </div>
        {planned.status === "impossible" ? <p className="form-error" role="alert">{copy.when.impossible}</p> : <p className="np-quiet">{copy.when.note}</p>}
      </section>
    </>
  );
}
