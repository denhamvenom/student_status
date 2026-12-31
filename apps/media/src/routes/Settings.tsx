import { useOutletContext } from "react-router";
import type { Member } from "../accessRefusal";
import { roles, settings } from "../copy";
import { InstallHelp } from "../pwa/InstallHelp";
import { useSignOut } from "../session";
import { Accounts } from "./Accounts";
import { NotificationChoices } from "./NotificationChoices";
import { PictureLimits } from "./PictureLimits";

/**
 * Who is signed in, the Sign out button the phone layout has no other place for, and help to install the app. A Reviewer or Admin also sees the
 * team's accounts, and an Admin sets picture limits here.
 */
export function Component() {
  const member = useOutletContext<Member>();
  const signOut = useSignOut();
  return (
    <>
      <section className="account">
        <h2>{settings.account}</h2>
        <dl className="rows">
          <div><dt>{settings.name}</dt><dd>{member.name}</dd></div>
          <div><dt>{settings.level}</dt><dd>{roles[member.role]}</dd></div>
        </dl>
        <button type="button" className="btn" onClick={signOut}>{settings.signOut}</button>
      </section>
      {member.role === "editor" ? null : <Accounts />}
      <NotificationChoices role={member.role} />
      {member.role === "admin" ? <PictureLimits /> : null}
      <InstallHelp />
    </>
  );
}
