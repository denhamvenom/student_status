import { compose as copy } from "./copy";
import type { PostFile } from "./files";
import { endsUpload } from "./phoneFiles";
import type { Removal, Session } from "./session";

type Ways = {
  session: Pick<Session, "removeFile">;
  /** Puts the question up; `remove` is run if the answer is Remove. */
  ask: (remove: () => void) => void;
  offerUndo: (removal: Removal) => void;
  say: (message: string) => void;
  /** Once the tile has gone. */
  after: () => void;
};

/** How a tile leaves the post: at once, with Undo, or, where an upload on the server ends with it and nothing brings that back, after a question. */
export function removeTile(file: PostFile, { session, ask, offerUndo, say, after }: Ways): void {
  const ends = endsUpload(file);
  const takeOut = () => {
    const removal = session.removeFile(file.key);
    if (removal) offerUndo(removal);
    else if (ends) say(copy.file.removed(file.name || copy.file.unnamed));
    after();
  };
  if (ends) ask(takeOut);
  else takeOut();
}
