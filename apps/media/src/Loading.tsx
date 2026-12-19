import { loading } from "./copy";

/** Skeleton rows in the final layout. No spinner. */
export function Loading() {
  return (
    <div className="boot" role="status">
      <span className="sr">{loading}</span>
      <div className="skel" aria-hidden="true" />
      <div className="skel" aria-hidden="true" />
      <div className="skel" aria-hidden="true" />
    </div>
  );
}
