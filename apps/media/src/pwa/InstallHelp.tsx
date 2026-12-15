import { useState } from "react";
import { Download } from "lucide-react";
import { install as copy } from "../copy";
import { chooseInstallView, manualInstallKind, type InstallOutcome } from "./install";
import { useInstallPrompt } from "./useInstallPrompt";

/**
 * Install help for this device. A browser with an install prompt gets an Install button; iPhone and iPad get the Add to Home Screen
 * steps; every other browser is told where its menu has the option. After the prompt closes, the result stays on screen.
 * Nothing shows once the app is installed.
 */
export function InstallHelp() {
  const { canInstall, installed, install } = useInstallPrompt();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<InstallOutcome | null>(null);
  const view = chooseInstallView({ device: navigator, installed, canInstall, outcome });
  if (view === "none") return null;

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setOutcome(await install());
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="install" aria-labelledby="install-heading">
      <h2 id="install-heading">{copy.heading}</h2>
      <p className="muted">{copy.intro}</p>
      {view === "prompt" || view === "dismissed" ? (
        <button type="button" className="btn" aria-disabled={busy} onClick={() => void run()}>
          <Download aria-hidden="true" strokeWidth={1.75} />
          {busy ? copy.installing : copy.button}
        </button>
      ) : null}
      {view === "dismissed" ? <p role="status">{copy.dismissed}</p> : null}
      {view === "accepted" ? <p role="status">{copy.accepted}</p> : null}
      {view === "ios" ? (
        <>
          <h3>{copy.iosHeading}</h3>
          <ol className="steps">{copy.iosSteps.map(step => <li key={step}>{step}</li>)}</ol>
        </>
      ) : null}
      {view === "iosOtherBrowser" ? <p>{copy.iosOtherBrowser}</p> : null}
      {view === "manual" ? <p>{copy.menu[manualInstallKind()]}</p> : null}
    </section>
  );
}
