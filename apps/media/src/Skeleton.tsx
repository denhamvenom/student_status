import { loading } from "./copy";

/** Picture tiles in the final layout while the Media library loads, in as many columns as the results will use. */
export function TilesSkeleton({ columns }: { columns: number }) {
  return (
    <div className="lib-grid" role="status" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      <span className="sr">{loading}</span>
      {Array.from({ length: columns }, (_, column) => (
        <div key={column} className="lib-col" aria-hidden="true">
          {[0, 1].map(row => <div key={row} className="skel lib-skel" style={{ aspectRatio: (column + row) % 2 ? "4 / 5" : "1" }} />)}
        </div>
      ))}
    </div>
  );
}

/** Rows in the final layout while a list loads. No spinner (DESIGN.md section 5). */
export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="rows-skel" role="status">
      <span className="sr">{loading}</span>
      {Array.from({ length: rows }, (_, index) => <div key={index} className="skel" aria-hidden="true" />)}
    </div>
  );
}
