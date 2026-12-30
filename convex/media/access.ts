import { v } from "convex/values";
import { query } from "../_generated/server";
import { requireMediaRole } from "../lib/mediaAccess";
import { mediaRoleValidator } from "../lib/mediaValidators";

/** The signed-in user's own id, Media role and display name. The id is only ever the caller's: the app uses it to keep one person's shared files from the next. A user with no grant gets "none"; the app shows its own no-access screen. */
export const me = query({
  args: {},
  returns: v.object({ role: mediaRoleValidator, name: v.string(), userId: v.id("appUsers") }),
  handler: async ctx => {
    const { user, role } = await requireMediaRole(ctx, "none");
    return { role, name: user.name, userId: user._id };
  },
});
