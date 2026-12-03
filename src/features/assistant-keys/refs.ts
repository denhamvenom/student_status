import { makeFunctionReference } from 'convex/server'
import type {
  AssistantActivityItem, AssistantConfirmationMode, AssistantConnectionLifetime, AssistantExpiryChoice, AssistantKeySummary, AssistantOtherKeySummary, AssistantPendingRequestSummary, AssistantScopes,
} from '../../../shared/assistant-keys'

/**
 * References to the Coach functions in convex/assistantKeys.ts, typed by hand so the screen works before
 * `convex/_generated/api` is regenerated to include that module (the same pattern convex/lib/assistantRefs.ts uses).
 * Keep in step with the functions' validators.
 */
export const assistantKeyRefs = {
  listKeys: makeFunctionReference<'query', { now: number }, AssistantKeySummary[]>('assistantKeys:listKeys'),
  createKey: makeFunctionReference<'mutation', { name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: AssistantExpiryChoice }, { keyId: string; token: string; prefix: string; expiresAt: number }>('assistantKeys:createKey'),
  updateKey: makeFunctionReference<'mutation', { keyId: string; name?: string; scopes?: AssistantScopes; confirmationMode?: AssistantConfirmationMode }, null>('assistantKeys:updateKey'),
  renewKey: makeFunctionReference<'mutation', { keyId: string; expiry: AssistantConnectionLifetime }, { expiresAt: number }>('assistantKeys:renewKey'),
  revokeKey: makeFunctionReference<'mutation', { keyId: string }, null>('assistantKeys:revokeKey'),
  pauseKey: makeFunctionReference<'mutation', { keyId: string }, null>('assistantKeys:pauseKey'),
  resumeKey: makeFunctionReference<'mutation', { keyId: string }, null>('assistantKeys:resumeKey'),
  listPendingRequests: makeFunctionReference<'query', { now: number }, AssistantPendingRequestSummary[]>('assistantKeys:listPendingRequests'),
  approvePendingRequest: makeFunctionReference<'mutation', { requestId: string }, { status: 'approved' | 'failed' | 'expired'; failureMessage: string | null }>('assistantKeys:approvePendingRequest'),
  denyPendingRequest: makeFunctionReference<'mutation', { requestId: string }, null>('assistantKeys:denyPendingRequest'),
  featureState: makeFunctionReference<'query', Record<string, never>, { enabled: boolean }>('assistantKeys:featureState'),
  otherCoachesKeys: makeFunctionReference<'query', { now: number }, AssistantOtherKeySummary[]>('assistantKeys:otherCoachesKeys'),
  keyActivity: makeFunctionReference<'query', { keyId: string; now: number }, AssistantActivityItem[]>('assistantKeys:keyActivity'),
}
