import { httpRouter } from "convex/server";
import { auth } from "./auth";
import * as assistant from "./assistantHttp";
import * as mcp from "./assistantMcp";
import * as oauth from "./assistantOAuthHttp";
import { ASSISTANT_API_PREFIX } from "../shared/assistant-keys";

const http = httpRouter();
auth.addHttpRoutes(http);
// Assistant keys API (contract in shared/assistant-keys.ts). No CORS headers: it is for local bots, not browsers.
http.route({ path: `${ASSISTANT_API_PREFIX}/whoami`, method: "GET", handler: assistant.whoami });
http.route({ path: `${ASSISTANT_API_PREFIX}/operations`, method: "GET", handler: assistant.operations });
http.route({ path: `${ASSISTANT_API_PREFIX}/run`, method: "POST", handler: assistant.run });
http.route({ pathPrefix: `${ASSISTANT_API_PREFIX}/requests/`, method: "GET", handler: assistant.requestStatus });
// Claude custom connector: the MCP endpoint and its sign-in (OAuth 2.1). Called by Claude's servers, so no CORS headers.
http.route({ path: oauth.MCP_PATH, method: "POST", handler: mcp.mcpPost });
http.route({ path: oauth.MCP_PATH, method: "GET", handler: mcp.mcpNotAllowed });
http.route({ path: oauth.MCP_PATH, method: "DELETE", handler: mcp.mcpNotAllowed });
http.route({ path: oauth.PROTECTED_RESOURCE_PATH, method: "GET", handler: oauth.protectedResourceMetadata });
http.route({ path: `${oauth.PROTECTED_RESOURCE_PATH}${oauth.MCP_PATH}`, method: "GET", handler: oauth.protectedResourceMetadata });
http.route({ path: oauth.AUTHORIZATION_SERVER_PATH, method: "GET", handler: oauth.authorizationServerMetadata });
http.route({ path: "/register", method: "POST", handler: oauth.register });
http.route({ path: "/authorize", method: "GET", handler: oauth.authorize });
http.route({ path: "/token", method: "POST", handler: oauth.token });
http.route({ path: "/revoke", method: "POST", handler: oauth.revoke });
export default http;
