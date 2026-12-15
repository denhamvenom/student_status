import { useAuthActions } from "@convex-dev/auth/react";
import { useOutletContext } from "react-router";
import type { Member } from "../accessRefusal";
import { roles, settings } from "../copy";

/** Who is signed in, and the Sign out button the phone layout has no other place for. */
export function Component() {
  const member = useOutletContext<Member>();
  const { signOut } = useAuthActions();
  return (
    <section className="account">
      <h2>{settings.account}</h2>
      <dl className="rows">
        <div><dt>{settings.name}</dt><dd>{member.name}</dd></div>
        <div><dt>{settings.level}</dt><dd>{roles[member.role]}</dd></div>
      </dl>
      <button type="button" className="btn" onClick={() => { void signOut(); }}>{settings.signOut}</button>
    </section>
  );
}
