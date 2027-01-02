import type { ReactNode } from "react";
import { loading } from "./copy";

/** Skeleton rows in the final layout, or words instead. No spinner. */
export function Loading({ children }: { children?: ReactNode }) {
  if (children) return <div className="boot boot-words" role="status">{children}</div>;
  return (
    <div className="boot" role="status">
      <span className="sr">{loading}</span>
      <div className="skel" aria-hidden="true" />
      <div className="skel" aria-hidden="true" />
      <div className="skel" aria-hidden="true" />
    </div>
  );
}
