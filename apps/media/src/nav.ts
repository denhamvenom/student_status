import { Calendar, CircleCheck, Image, LayoutTemplate, List, Settings, Tag, type LucideIcon } from "lucide-react";
import { pages } from "./copy";
import { EVERYONE, type Audience, type StaffRole } from "./access";

export type NavItem = {
  id: "calendar" | "mine" | "review" | "media" | "directory" | "templates" | "settings";
  path: string;
  label: string;
  tabLabel: string;
  icon: LucideIcon;
  audience: Audience;
};

/** The demo NAV (venom-media/mockup/js/app.js): My posts for Editors, Review queue for Reviewers and Admins. */
export const NAV: readonly NavItem[] = [
  { id: "calendar", path: "/calendar", label: pages.calendar.nav, tabLabel: pages.calendar.tab, icon: Calendar, audience: EVERYONE },
  { id: "mine", path: "/mine", label: pages.mine.nav, tabLabel: pages.mine.tab, icon: List, audience: ["editor"] },
  { id: "review", path: "/review", label: pages.review.nav, tabLabel: pages.review.tab, icon: CircleCheck, audience: ["reviewer", "admin"] },
  { id: "media", path: "/media", label: pages.media.nav, tabLabel: pages.media.tab, icon: Image, audience: EVERYONE },
  { id: "directory", path: "/directory", label: pages.directory.nav, tabLabel: pages.directory.tab, icon: Tag, audience: EVERYONE },
  { id: "templates", path: "/templates", label: pages.templates.nav, tabLabel: pages.templates.tab, icon: LayoutTemplate, audience: EVERYONE },
  { id: "settings", path: "/settings", label: pages.settings.nav, tabLabel: pages.settings.tab, icon: Settings, audience: EVERYONE },
];

export function navFor(role: StaffRole): NavItem[] {
  return NAV.filter(item => item.audience.includes(role));
}
