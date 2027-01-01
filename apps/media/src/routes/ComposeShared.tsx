import { ScreenBoundary } from "../ScreenBoundary";
import { shared as copy } from "../share/copy";
import { SharedFiles } from "../share/SharedFiles";

export function Component() {
  return <ScreenBoundary message={copy.readFailed}><SharedFiles /></ScreenBoundary>;
}
