import { useOnline } from "./connection";
import { noConnection, sharedFilesStay } from "./copy";
import { Loading } from "./Loading";
import { openedByShare } from "./share/inboxStore";

/** While the server is asked who this is. Without a connection that has no end, so then it says so. Nobody is known yet, so the shared files are not looked at. */
export function Connecting() {
  const online = useOnline();
  return <Loading>{online ? null : <><p>{noConnection}</p>{openedByShare() ? <p>{sharedFilesStay}</p> : null}</>}</Loading>;
}
