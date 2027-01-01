import { Wasp } from "./components";
import { useOnline } from "./connection";
import { brand, noConnection, sharedFilesStay } from "./copy";
import { Loading } from "./Loading";
import { openedByShare } from "./share/inboxStore";

/** While the server is asked who this is. Without a connection that has no end, so then it says so. Nobody is known yet, so the shared files are not looked at. */
export function Connecting() {
  const online = useOnline();
  if (online) return <Loading />;
  return (
    <Loading>
      <div className="empty">
        <Wasp />
        <p className="boot-app">{brand.name}</p>
        <h2>{noConnection}</h2>
        {openedByShare() ? <p className="empty-note">{sharedFilesStay}</p> : null}
      </div>
    </Loading>
  );
}
