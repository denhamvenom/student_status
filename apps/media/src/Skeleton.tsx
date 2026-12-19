import { loading } from "./copy";

/** Rows in the final layout while a list loads. No spinner (DESIGN.md section 5). */
export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="rows-skel" role="status">
      <span className="sr">{loading}</span>
      {Array.from({ length: rows }, (_, index) => <div key={index} className="skel" aria-hidden="true" />)}
    </div>
  );
}
