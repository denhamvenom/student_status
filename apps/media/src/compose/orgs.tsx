import { useEffect, useRef } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Check, Star } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { searchTerms } from "../../../../convex/lib/mediaFields";
import { loading } from "../copy";
import { useDebounced } from "../useDebounced";
import { compose as copy } from "./copy";

// Organizations from the Directory, for the tag search, the "@" in the caption and the sponsor. Favorites come first.

export type Org = FunctionReturnType<typeof api.media.directory.search>[number];

const BROWSE = 25;

/** Name, handle, Page and team number in one search. With nothing typed: the favorites, then the first of the list. Undefined while loading. */
export function useOrgs(text: string, category?: "sponsors"): Org[] | undefined {
  const terms = searchTerms(text);
  // Clearing the box takes effect at once; typing waits for a pause.
  const settled = useDebounced(terms, 200);
  const query = terms ? settled : "";
  const scope = category ? { category } : {};
  const found = useQuery(api.media.directory.search, query ? { text: query, ...scope } : "skip");
  const stars = useQuery(api.media.directory.favorites, query ? "skip" : {});
  const browse = usePaginatedQuery(api.media.directory.list, query ? "skip" : scope, { initialNumItems: BROWSE });
  let current: Org[] | undefined;
  if (terms && !query) current = undefined;
  else if (query) current = found && [...found.filter(org => org.favorite), ...found.filter(org => !org.favorite)];
  else if (stars && browse.status !== "LoadingFirstPage") current = [...stars.filter(star => !category || star.category === category), ...browse.results.filter(org => !org.favorite)];
  // The last results stay while new ones load, so the list does not flash.
  const last = useRef<Org[] | undefined>(undefined);
  useEffect(() => { if (current) last.current = current; });
  return current ?? last.current;
}

type ListProps = { id: string; orgs: Org[] | undefined; chosen: ReadonlySet<Id<"directoryOrgs">>; empty: string; onPick: (org: Org) => void; label: string; /** The one the arrow keys are on, when the list is worked from a text box. */ active?: number };

export function OrgList({ id, orgs, chosen, empty, onPick, label, active }: ListProps) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { if (active !== undefined) list.current?.children[active]?.scrollIntoView({ block: "nearest" }); }, [active]);
  if (!orgs) return <p className="np-quiet" role="status">{loading}</p>;
  if (orgs.length === 0) return <p className="np-quiet" role="status">{empty}</p>;
  return (
    <ul ref={list} id={id} className="np-options" aria-label={label}>
      {orgs.map((org, at) => (
        <li key={org._id}>
          {/* The press must not take the focus from the caption, where the "@" is. */}
          <button type="button" className={at === active ? "np-option np-active" : "np-option"} aria-pressed={chosen.has(org._id)} onPointerDown={event => { if (active !== undefined) event.preventDefault(); }} onClick={() => onPick(org)}>
            <span className="np-option-main">
              <strong>{org.name}</strong>
              <small>{[org.instagramHandle ? `@${org.instagramHandle}` : copy.noHandle, org.facebookPageName].filter(Boolean).join(" · ")}</small>
            </span>
            {org.favorite ? <Star className="np-star" role="img" aria-label={copy.favorite} fill="currentColor" strokeWidth={1.75} /> : null}
            {chosen.has(org._id) ? <Check aria-hidden="true" strokeWidth={2.5} /> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
