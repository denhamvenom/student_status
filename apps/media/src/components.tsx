import type { ReactNode } from "react";
import { Link } from "react-router";
import { brand } from "./copy";

/** The small wasp mark above an empty state: the black-text logo on light surfaces, the white-text one on dark. */
function Wasp() {
  return (
    <span className="wasp" aria-hidden="true">
      <img className="on-light" src="/assets/logos/logo-mark-black-text.png" alt="" />
      <img className="on-dark" src="/assets/logos/logo-mark-white-text.png" alt="" />
    </span>
  );
}

/** A bold line, and at most one action (DESIGN.md section 5, "Empty states"). */
export function EmptyState({ title, action, children }: { title: string; action?: { label: string; to: string }; children?: ReactNode }) {
  return (
    <div className="empty">
      <Wasp />
      <h2>{title}</h2>
      {action ? <Link className="btn" to={action.to}>{action.label}</Link> : null}
      {children}
    </div>
  );
}

export function Logo({ className }: { className?: string }) {
  return <img className={className} src="/assets/logos/logo-mark-white-text.png" alt={brand.logoAlt} />;
}
