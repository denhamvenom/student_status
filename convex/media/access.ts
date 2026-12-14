import { v } from "convex/values";
import { query } from "../_generated/server";
import { requireMediaRole } from "../lib/mediaAccess";
import { mediaRoleValidator } from "../lib/mediaValidators";

/** The signed-in user's Media role and display name. A user with no grant gets "none"; the app shows its own no-access screen. */
export const me = query({
  args: {},
  returns: v.object({ role: mediaRoleValidator, name: v.string() }),
  handler: async ctx => {
    const { user, role } = await requireMediaRole(ctx, "none");
    return { role, name: user.name };
  },
});
