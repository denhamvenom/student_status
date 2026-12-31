import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { ChevronLeft } from "lucide-react";
import { subteamOptions } from "../../../../src/lib/subteams";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { EmptyState } from "../components";
import { backToReview, empty, review as copy } from "../copy";
import { Decide, targetOf } from "../review/Decide";
import { leaveNotice } from "../review/handoff";
import { useLeftNotice, useLoadedAt, useOffline, useShortcuts } from "../review/hooks";
import { History, KeptDetails, KeptPreview } from "../review/KeptCopy";
import type { KeyCommand } from "../review/keys";
import { flagsNow, metaWords, nextToReview, stepped } from "../review/logic";
import { Flags, Offline, useShortcutSheet } from "../review/parts";
import { useDecisions } from "../review/useDecisions";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { PHONE, useMedia } from "../useMedia";
import { useNow } from "../useNow";

const PAGE_SIZE = 20;

type Decisions = ReturnType<typeof useDecisions>;

function PostScreen({ postId }: { postId: Id<"posts"> }) {
  const phone = useMedia(PHONE);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const team = subteamOptions.find(option => option === params.get("team")) ?? null;
  const suffix = team ? `?team=${encodeURIComponent(team)}` : "";
  const now = useNow();
  const loadedAt = useLoadedAt(now);
  const detail = useQuery(api.media.review.get, { postId, now: loadedAt });
  // The queue this post came from, to know which one comes next.
  const { results: rows } = usePaginatedQuery(api.media.review.queue, team ? { now: loadedAt, teamLabel: team } : { now: loadedAt }, { initialNumItems: PAGE_SIZE });
  const offline = useOffline();
  const sheet = useShortcutSheet();

  const open = (id: Id<"posts">) => `/review/${id}${suffix}`;
  const back = `/review${suffix}`;
  const next = nextToReview(rows, postId);

  const decisions: Decisions = useDecisions({
    offline,
    onDecided: ({ decided, next: following, notice }) => {
      if (decided.length === 0) {
        if (notice) decisions.announce(notice);
        return;
      }
      if (notice) leaveNotice(notice);
      // Replaced, so Back does not return to a post that is already decided.
      void navigate(following ? open(following) : back, { replace: true });
    },
    onUndone: restored => {
      const [first] = restored;
      if (first) void navigate(open(first[0]), { replace: true });
    },
  });
  // Arriving from a decision: the button that was pressed is gone, so the new post starts at the top with the focus on it.
  useLeftNotice(notice => {
    decisions.announce(notice);
    window.scrollTo(0, 0);
    document.getElementById("view")?.focus({ preventScroll: true });
  });

  const target = detail ? targetOf(detail) : null;
  const canDecide = detail?.status === "pending" && !detail.mine && !decisions.busy;

  function run(command: KeyCommand) {
    if (command === "help") return sheet.openSheet();
    if (command === "undo") return decisions.undoShown();
    if (command === "next" || command === "previous") {
      const id = stepped(rows.map(row => row.id), postId, command === "next" ? 1 : -1);
      if (id && id !== postId) void navigate(open(id), { replace: true });
      return;
    }
    if (!canDecide || !target) return;
    if (command === "approve") void decisions.approve([target], next, false);
    else decisions.open("changes", target, next);
  }
  useShortcuts(run);

  let body;
  if (detail === undefined) body = <RowsSkeleton />;
  else if (detail === null || !target) body = <EmptyState title={empty.reviewPost} action={{ label: backToReview, to: back }} />;
  else {
    const heading = (
      <>
        <h2 className="rv-title">{detail.title}</h2>
        <p className="mine-meta">{metaWords(detail, now)}</p>
      </>
    );
    const flags = <Flags flags={flagsNow(detail.flags, detail.plannedAt, now, detail.status)} heading />;
    body = (
      <>
        <div className="row sb page-actions">
          <Link className="btn sm" to={back}><ChevronLeft aria-hidden="true" strokeWidth={1.75} />{backToReview}</Link>
          {sheet.button}
        </div>
        <Offline offline={offline} />
        <div className="rv-page">
          {/* On a phone, what the post is and what to check come before it, ahead of the bar with Approve. */}
          {phone ? <div className="rv-head">{heading}{flags}</div> : null}
          <div className="rv-first"><KeptPreview detail={detail} now={now} /></div>
          <div className="rv-side">
            {phone ? null : heading}
            <Decide
              detail={detail} now={now} busy={decisions.busy} dock
              onApprove={() => void decisions.approve([target], next, false)}
              onChanges={() => decisions.open("changes", target, next)}
              onReject={() => decisions.open("reject", target, next)}
              onApproveOwn={() => void decisions.approveOwn(target, next)}
            />
            {phone ? null : flags}
            <KeptDetails detail={detail} now={now} />
            <History decisions={detail.decisions} now={now} />
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {body}
      {sheet.sheet}
      {decisions.region}
    </>
  );
}

export function Component() {
  const { postId } = useParams();
  // A new screen for each post, so nothing typed or open for one carries to the next.
  return <ScreenBoundary key={postId} message={copy.postLoadFailed}><PostScreen postId={postId as Id<"posts">} /></ScreenBoundary>;
}
