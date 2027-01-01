import { Suspense, lazy, useEffect, useMemo, type ComponentType } from "react";
import { Link, NavLink, Navigate, Outlet, matchPath, useLocation } from "react-router";
import { Moon, Plus, Sun } from "lucide-react";
import type { Member } from "./accessRefusal";
import { homePath } from "./access";
import { Bell } from "./bell/Bell";
import { brand, roles, shell } from "./copy";
import { Logo } from "./components";
import { navFor } from "./nav";
import { useShownTitle } from "./pageTitle";
import { ROUTES, newPostFor, preloadRoute } from "./routes";
import { useSignOut } from "./session";
import { useTheme } from "./theme";

// Not in the first load. When its code can't be fetched the app goes on without the line.
const SharedNotice = lazy(() => import("./share/Notice").then(({ Notice }) => Notice, (): ComponentType => () => null).then(Line => ({ default: Line })));

const avatarTone = (name: string) => `av${name.length % 6}`;

/** Finds the screen the address belongs to, so the title, nav highlight and role check all agree. */
function currentRoute(pathname: string) {
  return ROUTES.find(route => matchPath({ path: `/${route.path}`, end: true }, pathname));
}

function ThemeButton() {
  const { theme, toggle } = useTheme();
  // The name says what the button will do, so it does not also need a pressed state.
  const label = theme === "dark" ? shell.switchToLight : shell.switchToDark;
  return (
    <button type="button" className="btn iconbtn" onClick={toggle} aria-label={label} title={label}>
      {theme === "dark" ? <Sun aria-hidden="true" strokeWidth={1.75} /> : <Moon aria-hidden="true" strokeWidth={1.75} />}
    </button>
  );
}

export function Shell({ member }: { member: Member }) {
  const signOut = useSignOut();
  const { pathname, search } = useLocation();
  const route = currentRoute(pathname);
  const ownTitle = useShownTitle();
  const items = useMemo(() => navFor(member.role), [member.role]);

  // Preload the screens this role can reach while the browser is idle, so a tap on the nav opens at once.
  useEffect(() => {
    const preloadAll = () => items.forEach(item => preloadRoute(item.id));
    const idle = window.requestIdleCallback?.(preloadAll);
    const timer = idle === undefined ? window.setTimeout(preloadAll, 1500) : undefined;
    return () => {
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [items]);

  useEffect(() => { document.title = `${ownTitle ?? route?.title ?? brand.name} · ${brand.name}`; }, [ownTitle, route]);

  // The entry page sends each role to its own start screen. An unknown address, or a screen another role owns, goes there too.
  if (!route || !route.audience.includes(member.role)) return <Navigate to={homePath(member.role)} replace />;

  const newPost = newPostFor(route, member.role, search);
  return (
    <>
      <a className="skip" href="#view">{shell.skip}</a>
      <div className="app">
        <aside className="side">
          <div className="brand">
            <Logo />
            <span>{brand.name}<small>{brand.team}</small></span>
          </div>
          <nav aria-label={shell.mainNav}>
            <ul className="nav">
              {items.map(item => (
                <li key={item.id}>
                  <NavLink to={item.path} onPointerEnter={() => preloadRoute(item.id)} onFocus={() => preloadRoute(item.id)}>
                    <item.icon aria-hidden="true" strokeWidth={1.75} />
                    <span>{item.label}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="foot">
            <div className="me">
              <div className={`avatar ${avatarTone(member.name)}`} aria-hidden="true">{member.name[0]}</div>
              <div>
                <strong>{member.name}</strong>
                <small>{roles[member.role]}</small>
                <button type="button" className="link" onClick={signOut}>{shell.signOut}</button>
              </div>
            </div>
          </div>
        </aside>
        <div className="main">
          <header className="topbar">
            <span className="logo-plate"><Logo /></span>
            <h1>
              <span className="t-l">{ownTitle ?? route.title}</span>
              <span className="t-s">{ownTitle ?? route.phoneTitle}</span>
            </h1>
            <div className="tools">
              <Bell />
              <ThemeButton />
            </div>
            {newPost !== "hide" ? <Link className={newPost === "show" ? "btn primary new-post" : "btn new-post"} to="/compose" onPointerEnter={() => preloadRoute("compose")} onFocus={() => preloadRoute("compose")}><Plus aria-hidden="true" strokeWidth={2} />{shell.newPost}</Link> : null}
          </header>
          {/* Outside the screens, so it stays where it is from one to the next. */}
          {route.id === "composeShared" ? null : <Suspense fallback={null}><SharedNotice /></Suspense>}
          <main className="content" id="view" tabIndex={-1}>
            <Outlet context={member} />
          </main>
        </div>
      </div>
      {newPost === "show" ? <Link className="fab" to="/compose" aria-label={shell.newPost} title={shell.newPost}><Plus aria-hidden="true" strokeWidth={2} /></Link> : null}
      <nav className="tabbar" aria-label={shell.mainNav}>
        {items.map(item => (
          <NavLink key={item.id} to={item.path} onPointerDown={() => preloadRoute(item.id)}>
            <item.icon aria-hidden="true" strokeWidth={1.75} />
            <span>{item.tabLabel}</span>
          </NavLink>
        ))}
      </nav>
    </>
  );
}
