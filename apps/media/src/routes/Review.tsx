import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { ChevronRight, CircleDashed, Film, Image as ImageIcon } from "lucide-react";
import { subteamOptions } from "../../../../src/lib/subteams";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { EmptyState } from "../components";
import { backToReview, empty, review as copy } from "../copy";
import { Decide, targetOf } from "../review/Decide";
import { useLeftNotice, useLoadedAt, useOffline, usePane, useShortcuts } from "../review/hooks";
import { History, KeptDetails, KeptPreview } from "../review/KeptCopy";
import type { KeyCommand } from "../review/keys";
import { MAX_SELECTED, afterDecision, allPicked, anyLeftOut, canApprove, chosen, flagsNow, metaWords, stepped, toggled, type LeftOut, type QueueRow, type Refused, type Selection } from "../review/logic";
import { DecisionButtons, Flags, Offline, useShortcutSheet } from "../review/parts";
import { useDecisions } from "../review/useDecisions";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useNow } from "../useNow";

const PAGE_SIZE = 20;
const TYPE_ICONS = { post: ImageIcon, reel: Film, story: CircleDashed } as const;
const NOTHING: { picked: Selection; leftOut: LeftOut | null } = { picked: new Map(), leftOut: null };

type Decisions = ReturnType<typeof useDecisions>;

type RowProps = {
  row: QueueRow; now: number; pane: boolean; to: string; current: boolean; picked: boolean; full: boolean; busy: boolean;
  onOpen: () => void; onPick: () => void; onApprove: () => void; onChanges: () => void; onReject: () => void;
};

function Row({ row, now, pane, to, current, picked, full, busy, onOpen, onPick, onApprove, onChanges, onReject }: RowProps) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const { picture } = row;
  const Icon = TYPE_ICONS[row.type];
  const approvable = canApprove(row);
  const body = (
    <>
      <span className="mine-pic">
        {picture && picture.url !== brokenUrl
          ? <img src={picture.url} alt="" width={picture.width} height={picture.height} loading="lazy" decoding="async" onError={() => setBrokenUrl(picture.url)} />
          : <Icon aria-hidden="true" strokeWidth={1.5} />}
      </span>
      <span className="rq-text">
        <strong>{row.title}</strong>
        <span className="mine-meta">{metaWords(row, now)}</span>
        <Flags flags={flagsNow(row.flags, row.plannedAt, now)} />
      </span>
    </>
  );
  return (
    <li className={["rq-row", picked ? "on" : "", current ? "cur" : "", !approvable ? "own" : row.mine ? "solo" : ""].filter(Boolean).join(" ")}>
      {!approvable ? <span aria-hidden="true" /> : (
        <label className="rq-sel">
          <input type="checkbox" checked={picked} aria-disabled={full && !picked} onChange={onPick} />
          <span className="sr">{copy.select(row.title)}</span>
        </label>
      )}
      {pane
        ? <button type="button" className="rq-main" data-row={row.id} aria-current={current || undefined} onClick={onOpen}>{body}</button>
        : <Link className="rq-main" data-row={row.id} to={to}>{body}</Link>}
      {!approvable ? null : (
        <span className="rq-acts">
          <DecisionButtons busy={busy} gold={false} small named={row.title} onApprove={onApprove} {...(row.mine ? {} : { onChanges, onReject })} />
        </span>
      )}
    </li>
  );
}

type PaneProps = { postId: Id<"posts">; team: string | null; loadedAt: number; now: number; to: string; next: Id<"posts"> | null; decisions: Decisions; onBack: () => void };

/** The preview beside the list on a wide screen, with the screen's gold Approve. */
function Pane({ postId, team, loadedAt, now, to, next, decisions, onBack }: PaneProps) {
  const detail = useQuery(api.media.review.get, { postId, now: loadedAt });
  // Undo can name a post of a subteam the list no longer shows. It is closed unseen, and the list's first post opens.
  const outside = team !== null && !!detail && detail.authorTeamLabel !== team;
  useEffect(() => { if (outside) onBack(); });
  if (detail === undefined || outside) return <RowsSkeleton />;
  if (detail === null) return <EmptyState title={empty.reviewPost}><button type="button" className="btn" onClick={onBack}>{backToReview}</button></EmptyState>;
  const target = targetOf(detail);
  return (
    <>
      <h2 className="rv-title">{detail.title}</h2>
      <p className="mine-meta">{metaWords(detail, now)}</p>
      <Decide
        detail={detail} now={now} busy={decisions.busy}
        onApprove={() => void decisions.approve([target], next, false)}
        onChanges={() => decisions.open("changes", target, next)}
        onReject={() => decisions.open("reject", target, next)}
      />
      <Flags flags={flagsNow(detail.flags, detail.plannedAt, now, detail.status)} heading />
      <KeptPreview detail={detail} now={now} />
      <KeptDetails detail={detail} now={now} />
      <History decisions={detail.decisions} now={now} />
      <Link className="rq-full" to={to}>{copy.openFull}<ChevronRight aria-hidden="true" strokeWidth={1.75} /></Link>
    </>
  );
}

function QueueScreen() {
  const [params, setParams] = useSearchParams();
  const team = subteamOptions.find(option => option === params.get("team")) ?? null;
  const now = useNow();
  // Held still through the day. The planned time is also checked against `now`.
  const loadedAt = useLoadedAt(now);
  const { results: rows, status, loadMore } = usePaginatedQuery(api.media.review.queue, team ? { now: loadedAt, teamLabel: team } : { now: loadedAt }, { initialNumItems: PAGE_SIZE });
  const pane = usePane();
  const offline = useOffline();
  const sheet = useShortcutSheet();
  const [selection, setSelection] = useState(NOTHING);
  const [openId, setOpenId] = useState<Id<"posts"> | null>(null);
  const [refused, setRefused] = useState<Refused[]>([]);
  const area = useRef<HTMLDivElement>(null);
  const wantsFocus = useRef<Id<"posts"> | "list" | null>(null);

  // On a wide screen the first post opens by itself. It then stays open, also when someone else decides on it, so its new status is seen.
  // A filter change closes it. That is read from the address, which the router applies after the click: a post closed at the click
  // would be opened again from the old list.
  const [openedUnder, setOpenedUnder] = useState(team);
  const first = rows.at(0);
  if (openedUnder !== team) {
    setOpenedUnder(team);
    setOpenId(null);
  } else if (pane && openId === null && first) setOpenId(first.id);

  const ids = rows.map(row => row.id);
  const picked = chosen(selection.picked, rows);
  const pickedIds = new Set(picked.map(row => row.id));
  // What "Select all" would give. Hand-ticked posts stay, so it is all on once nothing more would be added.
  const everything = allPicked(rows, now, selection.picked);
  const allOn = picked.length > 0 && everything.selection.size === picked.length;
  const suffix = team ? `?team=${encodeURIComponent(team)}` : "";

  const decisions: Decisions = useDecisions({
    offline,
    onDecided: ({ decided, next, notice, refused: notApproved }) => {
      if (notice) decisions.announce(notice);
      setRefused(notApproved);
      if (decided.length === 0) return;
      setSelection(NOTHING);
      if (openId && decided.includes(openId)) setOpenId(next);
      wantsFocus.current = next ?? "list";
    },
    onUndone: restored => {
      const [back] = restored;
      if (!back) return;
      if (restored.length > 1) setSelection({ picked: new Map(restored), leftOut: null });
      if (pane) setOpenId(back[0]);
      wantsFocus.current = back[0];
    },
  });
  useLeftNotice(decisions.announce);

  // The loaded page was all decided, or all left out by the server, and more wait: fetch the next one rather than show a blank list.
  useEffect(() => { if (rows.length === 0 && status === "CanLoadMore") loadMore(PAGE_SIZE); }, [rows.length, status, loadMore]);

  const rowElement = (id: Id<"posts">) => area.current?.querySelector<HTMLElement>(`[data-row="${id}"]`);

  // When the button that was pressed leaves with its row, the focus goes to the row that took its place. Focus that is elsewhere stays there.
  useEffect(() => {
    const want = wantsFocus.current;
    if (!want) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const target = (want === "list" ? null : rowElement(want)) ?? area.current;
    if (!target) return;
    wantsFocus.current = null;
    target.focus({ preventScroll: true });
  });

  const nextTo = (id: Id<"posts">) => afterDecision(ids, id, [id]);

  function run(command: KeyCommand) {
    if (command === "help") return sheet.openSheet();
    if (command === "undo") return decisions.undoShown();
    if (command === "next" || command === "previous") {
      const id = stepped(ids, openId, command === "next" ? 1 : -1);
      if (!id) return;
      setOpenId(id);
      const element = rowElement(id);
      element?.focus({ preventScroll: true });
      element?.scrollIntoView({ block: "nearest" });
      return;
    }
    const row = rows.find(item => item.id === openId);
    if (!row || decisions.busy) return;
    if (command === "approve") { if (canApprove(row)) void decisions.approve([targetOf(row)], nextTo(row.id), false); }
    else if (!row.mine) decisions.open("changes", targetOf(row), nextTo(row.id));
  }
  useShortcuts(run);

  const chooseTeam = (option: string | null) => {
    setSelection(NOTHING);
    setRefused([]);
    setParams(option ? { team: option } : {}, { replace: true });
  };

  const bulkApprove = () => {
    if (decisions.busy) return;
    void decisions.approve(picked.map(targetOf), afterDecision(ids, openId, picked.map(row => row.id)), true);
  };

  const emptyList = rows.length === 0 && status === "Exhausted";
  const paneOpen = pane && openId !== null;

  let body;
  if (status === "LoadingFirstPage") body = <RowsSkeleton />;
  else if (emptyList && !paneOpen) {
    body = (
      <EmptyState title={empty.review}>
        {team ? <button type="button" className="btn" onClick={() => chooseTeam(null)}>{copy.showAll}</button> : null}
      </EmptyState>
    );
  } else {
    body = (
      <div className={paneOpen ? "rq has-pane" : "rq"}>
        <div className="rq-list">
          {picked.length > 0 || (selection.leftOut && anyLeftOut(selection.leftOut)) ? (
            <div className="rq-bulk">
              <strong role="status">{copy.selectedCount(picked.length)}</strong>
              <span className="row">
                <button type="button" className="btn sm" onClick={() => setSelection(allOn || picked.length === 0 ? NOTHING : { picked: everything.selection, leftOut: everything.leftOut })}>{allOn || picked.length === 0 ? copy.clearSelection : copy.selectAll}</button>
                {picked.length > 0 ? <button type="button" className="btn sm rv-go" aria-disabled={decisions.busy} onClick={bulkApprove}>{copy.approveCount(picked.length)}</button> : null}
              </span>
              {selection.leftOut && anyLeftOut(selection.leftOut) ? <p className="muted">{copy.leftOut(selection.leftOut.flagged, selection.leftOut.own, selection.leftOut.over)}</p> : null}
              {picked.length >= MAX_SELECTED ? <p className="muted">{copy.atMost(MAX_SELECTED)}</p> : null}
            </div>
          ) : null}
          {rows.length > 0 ? (
            <ul className="rq-rows" aria-label={copy.listLabel}>
              {rows.map(row => (
                <Row
                  key={row.id} row={row} now={now} pane={pane} to={`/review/${row.id}${suffix}`} current={openId === row.id} busy={decisions.busy}
                  picked={pickedIds.has(row.id)} full={picked.length >= MAX_SELECTED}
                  onOpen={() => setOpenId(row.id)}
                  onPick={() => setSelection({ picked: toggled(selection.picked, rows, row), leftOut: null })}
                  onApprove={() => void decisions.approve([targetOf(row)], nextTo(row.id), false)}
                  onChanges={() => decisions.open("changes", targetOf(row), nextTo(row.id))}
                  onReject={() => decisions.open("reject", targetOf(row), nextTo(row.id))}
                />
              ))}
            </ul>
          ) : emptyList ? <p className="qempty">{empty.review}</p> : <RowsSkeleton />}
          {rows.length > 0 && (status === "CanLoadMore" || status === "LoadingMore") ? (
            <div className="more"><button type="button" className="btn" aria-disabled={status === "LoadingMore"} onClick={() => { if (status === "CanLoadMore") loadMore(PAGE_SIZE); }}>{copy.showMore}</button></div>
          ) : null}
        </div>
        {paneOpen ? (
          <aside className="rq-pane" aria-label={copy.preview}>
            {/* A new pane for each post, so a second press of Enter never lands on the next post's Approve. */}
            <ScreenBoundary key={openId} message={copy.previewLoadFailed}>
              <Pane
                postId={openId} team={team} loadedAt={loadedAt} now={now} to={`/review/${openId}${suffix}`} next={nextTo(openId)} decisions={decisions}
                onBack={() => setOpenId(null)}
              />
            </ScreenBoundary>
          </aside>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <div className="rq-top">
        <div className="fchips rq-chips" role="group" aria-label={copy.subteamGroup}>
          {[null, ...subteamOptions].map(option => <button key={option ?? copy.all} type="button" className="fchip" aria-pressed={team === option} onClick={() => chooseTeam(option)}>{option ?? copy.all}</button>)}
        </div>
        {sheet.button}
      </div>
      <Offline offline={offline} />
      {refused.length > 0 ? (
        <div className="rv-refused" role="alert">
          <strong>{copy.notApprovedHeading}</strong>
          <ul>{refused.map(item => <li key={item.postId}>{copy.refusedLine(item.title, item.why)}</li>)}</ul>
          <button type="button" className="btn sm" onClick={() => setRefused([])}>{copy.dismiss}</button>
        </div>
      ) : null}
      {/* Takes the focus when the last row in reach is gone. */}
      <div ref={area} tabIndex={-1} className="rq-area">{body}</div>
      {sheet.sheet}
      {decisions.region}
    </>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><QueueScreen /></ScreenBoundary>;
}
