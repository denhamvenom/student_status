import { Link } from "react-router";
import { shared as copy } from "./copy";
import { useInbox } from "./useInbox";

/** One quiet line in the app frame while shared files are there. It only counts them. Google sign-in comes back to the start page, so this is the way to them. */
export function Notice() {
  const { seen } = useInbox();
  const count = seen.status === "shown" ? seen.files.length : 0;
  // The status region is always on the page, so a screen reader announces the line when it appears inside it. Files that can't be read are not mentioned here.
  return (
    <div role="status">
      {count === 0 ? null : (
        <div className="sh-notice">
          <p>{copy.notice(count)}</p>
          <Link className="btn sm" to="/compose/shared">{copy.open}</Link>
        </div>
      )}
    </div>
  );
}
