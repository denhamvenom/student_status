import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { ConvexReactClient } from "convex/react";
import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { failures } from "./copy";
import { Loading } from "./Loading";
import { UpdatePrompt } from "./pwa/UpdatePrompt";
import { captureInstallPrompt } from "./pwa/useInstallPrompt";
import { registerServiceWorker } from "./pwa/register";
import { router } from "./router";
import { guardSignOut, useHasLeft } from "./session";
import "./theme";
import "./index.css";

/** After a sign-out the app is gone from this page while the start page loads. */
function UntilSignedOut({ children }: { children: ReactNode }) {
  return useHasLeft() ? <Loading /> : children;
}

const convexUrl: string | undefined = import.meta.env.VITE_CONVEX_URL;
const root = document.getElementById("root");
if (!root) throw new Error("The page has no root element.");

if (!convexUrl) {
  console.error("VITE_CONVEX_URL is not set. Copy apps/media/.env.example to apps/media/.env.local and set it.");
  createRoot(root).render(<main className="notice"><p role="alert">{failures.start}</p></main>);
} else {
  captureInstallPrompt();
  registerServiceWorker();
  // On a shared device nothing may hold up signing out, so Convex's own "leave this page?" question is off. New post and the graphic editor ask by themselves.
  const client = new ConvexReactClient(convexUrl, { unsavedChangesWarning: false });
  guardSignOut(); // Before the app renders, so it hears "beforeunload" before the sign-in library does.
  createRoot(root).render(
    <StrictMode>
      <UntilSignedOut>
        <ConvexAuthProvider client={client} storageNamespace={`media:${convexUrl}`}>
          <RouterProvider router={router} />
          <UpdatePrompt />
        </ConvexAuthProvider>
      </UntilSignedOut>
    </StrictMode>,
  );
}
