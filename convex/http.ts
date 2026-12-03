import { httpRouter } from "convex/server";
import { auth } from "./auth";
import * as assistant from "./assistantHttp";
import { ASSISTANT_API_PREFIX } from "../shared/assistant-keys";

const http = httpRouter();
auth.addHttpRoutes(http);
// Assistant keys API (contract in shared/assistant-keys.ts). No CORS headers: it is for local bots, not browsers.
http.route({ path: `${ASSISTANT_API_PREFIX}/whoami`, method: "GET", handler: assistant.whoami });
http.route({ path: `${ASSISTANT_API_PREFIX}/operations`, method: "GET", handler: assistant.operations });
http.route({ path: `${ASSISTANT_API_PREFIX}/run`, method: "POST", handler: assistant.run });
http.route({ pathPrefix: `${ASSISTANT_API_PREFIX}/requests/`, method: "GET", handler: assistant.requestStatus });
export default http;
