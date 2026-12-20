import { parseHashtags, type DirectoryCategory } from "../../../convex/lib/mediaFields";

// What a person typed in the Templates and Directory forms, turned into the arguments the server takes. Only the cheap checks live here:
// the server (convex/media/*.ts) is the one that decides, and its sentence is shown when it refuses.

export type TemplateDraft = { name: string; body: string; facebook: string; hashtags: string };
export type TemplateProblem = "name" | "body" | "hashtags";
export type TemplateArgs = { name: string; body: string; facebook?: string; hashtags: string[] };

export function templateArgs(draft: TemplateDraft): { ok: true; args: TemplateArgs } | { ok: false; problem: TemplateProblem } {
  const name = draft.name.trim();
  if (!name) return { ok: false, problem: "name" };
  const body = draft.body.trim();
  if (!body) return { ok: false, problem: "body" };
  const hashtags = parseHashtags(draft.hashtags);
  if (!hashtags) return { ok: false, problem: "hashtags" };
  const facebook = draft.facebook.trim();
  return { ok: true, args: { name, body, ...(facebook ? { facebook } : {}), hashtags } };
}

export type OrgDraft = { name: string; category: DirectoryCategory; instagramHandle: string; facebookPageName: string; frcTeamNumber: string; instagramUserId: string; facebookPageId: string };
export type OrgArgs = { category: DirectoryCategory; name: string; instagramHandle?: string; facebookPageName?: string; frcTeamNumber?: string; instagramUserId?: string; facebookPageId?: string };

const optional = (text: string) => { const trimmed = text.trim(); return trimmed ? trimmed : undefined; };

/** Blank fields are left out, so the server clears them. A leading @ on the handle is dropped. */
export function orgArgs(draft: OrgDraft): { ok: true; args: OrgArgs } | { ok: false; problem: "name" } {
  const name = draft.name.trim();
  if (!name) return { ok: false, problem: "name" };
  const handle = optional(draft.instagramHandle.replace(/^\s*@+/, ""));
  const pageName = optional(draft.facebookPageName);
  // Only a Team has a team number. A number left in the form after the Type changed away from Teams is not saved.
  const team = draft.category === "teams" ? optional(draft.frcTeamNumber) : undefined;
  const instagramUserId = optional(draft.instagramUserId);
  const facebookPageId = optional(draft.facebookPageId);
  return {
    ok: true,
    args: {
      category: draft.category, name,
      ...(handle ? { instagramHandle: handle } : {}), ...(pageName ? { facebookPageName: pageName } : {}), ...(team ? { frcTeamNumber: team } : {}),
      ...(instagramUserId ? { instagramUserId } : {}), ...(facebookPageId ? { facebookPageId } : {}),
    },
  };
}
