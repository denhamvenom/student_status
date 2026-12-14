import { makeFunctionReference } from "convex/server";
import type { Id } from "../_generated/dataModel";
import type { AssistantConfirmationMode, AssistantRequestStatusName, AssistantScopes } from "../../shared/assistant-keys";

/**
 * References to convex/assistantKeys.ts functions, typed by hand so callers work before `convex/_generated/api` is
 * regenerated to include the module (the same pattern crons.ts uses). Keep in step with the functions' validators.
 */
export type AuthorizedKey = {
  keyId: Id<"assistantKeys">; keyName: string; keyPrefix: string; coachName: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode;
  createdAt: number; expiresAt: number; lastUsedAt: number | null;
};
export type RunWriteResult =
  | { status: "done"; operation: string; result: unknown }
  | { status: "preview"; operation: string; preview: string; previewNote: string[]; previewLines: string[]; needsApproval: boolean }
  | { status: "pending"; operation: string; requestId: Id<"assistantRequests">; preview: string; previewNote: string[]; previewLines: string[]; expiresAt: number };
export type RequestStatusResult = {
  requestId: Id<"assistantRequests">; operation: string; status: AssistantRequestStatusName; preview: string; previewNote: string[]; previewLines: string[]; createdAt: number; expiresAt: number;
  decidedAt: number | null; result: unknown; failureMessage: string | null;
};

export const assistantRefs = {
  authorizeRequest: makeFunctionReference<"mutation", { tokenHash: string }, AuthorizedKey>("assistantKeys:authorizeRequest"),
  runRead: makeFunctionReference<"query", { keyId: Id<"assistantKeys">; operation: string; args: unknown; now: number }, { result: unknown; auditArgs: unknown }>("assistantKeys:runRead"),
  recordRead: makeFunctionReference<"mutation", { keyId: Id<"assistantKeys">; operation: string; auditArgs: unknown }, null>("assistantKeys:recordRead"),
  runWrite: makeFunctionReference<"mutation", { keyId: Id<"assistantKeys">; operation: string; args: unknown; dryRun: boolean }, RunWriteResult>("assistantKeys:runWrite"),
  requestStatus: makeFunctionReference<"query", { keyId: Id<"assistantKeys">; requestId: string; now: number }, RequestStatusResult>("assistantKeys:requestStatus"),
  chargeWrite: makeFunctionReference<"mutation", { keyId: Id<"assistantKeys">; operation: string; args: unknown; dryRun: boolean }, null>("assistantKeys:chargeWrite"),
  trialWrite: makeFunctionReference<"mutation", { keyId: Id<"assistantKeys">; operation: string; args: unknown }, null>("assistantKeys:trialWrite"),
  executeApproved: makeFunctionReference<"mutation", { requestId: Id<"assistantRequests">; approverId: Id<"appUsers"> }, null>("assistantKeys:executeApproved"),
  sendExpiryReminders: makeFunctionReference<"mutation", Record<string, never>, null>("assistantKeys:sendExpiryReminders"),
  expirePendingRequests: makeFunctionReference<"mutation", Record<string, never>, null>("assistantKeys:expirePendingRequests"),
  recordRefusal: makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:recordRefusal"),
  checkUnusualUse: makeFunctionReference<"mutation", Record<string, never>, null>("assistantKeys:checkUnusualUse"),
  checkKeyUsage: makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:checkKeyUsageNow"),
  // Connected apps (convex/assistantOAuth.ts).
  authorizeAccess: makeFunctionReference<"mutation", { tokenHash: string; expectedResource: string }, AuthorizedKey>("assistantOAuth:authorizeAccess"),
  registerClient: makeFunctionReference<"mutation", { clientName: string | null; redirectUris: string[] }, OAuthFailure | { ok: true; clientId: string; createdAt: number; redirectUris: string[]; clientName: string | null }>("assistantOAuth:registerClient"),
  startConsent: makeFunctionReference<"mutation", {
    clientId: string; redirectUri: string; responseType: string | null; codeChallenge: string | null; codeChallengeMethod: string | null; state: string | null; resource: string | null; scope: string | null; expectedResource: string; issuer: string;
  }, { kind: "badClient"; description: string } | { kind: "redirectError"; error: string; description: string } | { kind: "ok"; requestId: string }>("assistantOAuth:startConsent"),
  exchangeCode: makeFunctionReference<"mutation", { code: string; clientId: string; redirectUri: string; codeVerifier: string; resource: string | null; expectedResource: string }, OAuthFailure | OAuthTokens>("assistantOAuth:exchangeCode"),
  refreshGrant: makeFunctionReference<"mutation", { refreshToken: string; clientId: string; resource: string | null; expectedResource: string }, OAuthFailure | OAuthTokens>("assistantOAuth:refreshGrant"),
  revokeToken: makeFunctionReference<"mutation", { token: string; clientId: string | null }, null>("assistantOAuth:revokeToken"),
  cleanupConnections: makeFunctionReference<"mutation", Record<string, never>, null>("assistantOAuth:cleanupConnections"),
};
/** retryAfterMs: a rate limit, answered with 429 and Retry-After. */
export type OAuthFailure = { ok: false; error: string; description: string; retryAfterMs?: number };
export type OAuthTokens = { ok: true; accessToken: string; refreshToken: string; expiresIn: number };
