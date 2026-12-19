import { EmptyState } from "../components";
import { backToReview, empty } from "../copy";

export function Component() { return <EmptyState title={empty.reviewPost} action={{ label: backToReview, to: "/review" }} />; }
