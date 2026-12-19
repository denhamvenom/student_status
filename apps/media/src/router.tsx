import { createBrowserRouter, type RouteObject } from "react-router";
import { Gate } from "./Gate";
import { LoadFailure, RouteFailure } from "./LoadFailure";
import { ROUTES, loadRoute } from "./routes";

// The sign-in gate is the one root route. It renders the shell, and the shell renders the matching child below.
// Each child has its own error screen, so a failing page keeps the shell and never reaches the gate.
const children: RouteObject[] = ROUTES.map(route => ({ path: route.path, lazy: () => loadRoute(route.id), errorElement: <RouteFailure /> }));

export const router = createBrowserRouter([
  { path: "/", element: <Gate />, errorElement: <LoadFailure />, children },
  { path: "*", element: <Gate />, errorElement: <LoadFailure /> },
]);
