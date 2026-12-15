import { EmptyState } from "../components";
import { empty, emptyNote } from "../copy";

export function Component() { return <EmptyState title={empty.calendar} note={emptyNote.calendar} />; }
