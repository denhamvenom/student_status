import { useEffect, useRef, useState, type ComponentType } from "react";
import { useSearchParams } from "react-router";
import { templates as copy } from "../copy";
import { graphics } from "../graphicEditor/copy";
import { tabAfter } from "../graphicEditor/tabs";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { CaptionTemplates } from "./CaptionTemplates";

type Tab = "caption" | "graphic";
const TABS: readonly Tab[] = ["caption", "graphic"];

/** The editor and the picture engine come only when this tab is opened. */
function GraphicTemplates() {
  const [loaded, setLoaded] = useState<{ Tab: ComponentType } | { error: unknown } | null>(null);
  useEffect(() => {
    let stale = false;
    import("../graphicEditor/GraphicTab").then(
      ({ GraphicTab }) => { if (!stale) setLoaded({ Tab: GraphicTab }); },
      (error: unknown) => { if (!stale) setLoaded({ error }); },
    );
    return () => { stale = true; };
  }, []);
  if (loaded && "error" in loaded) throw loaded.error;
  return loaded ? <loaded.Tab /> : <RowsSkeleton />;
}

export function Component() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "graphic" ? "graphic" : "caption";
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const open = (next: Tab) => { if (next !== tab) setParams(next === "graphic" ? { tab: "graphic" } : {}); };
  return (
    <>
      <div className="tabs" role="tablist" aria-label={copy.tabs.label}>
        {TABS.map(id => (
          <button
            key={id} ref={button => { buttons.current[id] = button; }} id={`tpl-tab-${id}`} type="button" role="tab" aria-selected={id === tab} aria-controls="tpl-panel" tabIndex={id === tab ? 0 : -1}
            onClick={() => open(id)}
            onKeyDown={event => { const next = tabAfter(event.key, TABS, tab); if (next) { event.preventDefault(); buttons.current[next]?.focus(); open(next); } }}
          >{copy.tabs[id]}</button>
        ))}
      </div>
      <div id="tpl-panel" role="tabpanel" aria-labelledby={`tpl-tab-${tab}`}>
        <ScreenBoundary key={tab} message={tab === "graphic" ? graphics.loadFailed : copy.loadFailed}>{tab === "graphic" ? <GraphicTemplates /> : <CaptionTemplates />}</ScreenBoundary>
      </div>
    </>
  );
}
