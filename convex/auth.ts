import Google from "@auth/core/providers/google";
import { convexAuth } from "@convex-dev/auth/server";
import { ConvexCredentials } from "@convex-dev/auth/providers/ConvexCredentials";
import { internal } from "./_generated/api";
import { env } from "./_generated/server";
import { allowedAuthRedirect } from "./lib/authRedirect";
import { requireMaintenanceAccess } from "./lib/maintenanceAccess";
import { developerSignInEnabled } from "./lib/developerSignIn";

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [ConvexCredentials({
    id: "parentEmail",
    authorize: async (credentials, ctx) => {
      if (credentials.kind === "invite" && typeof credentials.token === "string") {
        const userId = await ctx.runMutation(internal.parentEmailAuth.consumeInvite, { token: credentials.token });
        return userId ? { userId } : null;
      }
      if (credentials.kind === "otp" && typeof credentials.email === "string" && typeof credentials.code === "string") {
        const userId = await ctx.runMutation(internal.parentEmailAuth.consumeCode, { email: credentials.email, code: credentials.code });
        return userId ? { userId } : null;
      }
      return null;
    },
  }), ConvexCredentials({
    // Development-only fictional accounts; see docs/DECISIONS.md "Developer sign-in".
    id: "developer",
    authorize: async (credentials, ctx) => {
      if (!developerSignInEnabled() || typeof credentials.persona !== "string" || typeof credentials.key !== "string") return null;
      const userId = await ctx.runMutation(internal.developerSignIn.consume, { persona: credentials.persona, key: credentials.key });
      return userId ? { userId } : null;
    },
  }), Google({
    // Always show Google's account chooser, so someone signed in to the wrong Google account can pick another one
    // instead of Google silently reusing it. Applies to every `signIn("google")` path (sign-in, invitations, switching).
    authorization: { params: { prompt: "select_account" } },
    profile(profile) {
      if (profile.email_verified !== true || !profile.email) throw new Error("A verified Google email is required.");
      requireMaintenanceAccess(profile.email);
      return {
        id: profile.sub,
        name: profile.name,
        email: profile.email,
        image: profile.picture,
        // Convex Auth otherwise treats OAuth email as verified by default.
        emailVerified: profile.email_verified === true,
      };
    },
  })],
  callbacks: {
    async redirect({ redirectTo }) {
      const studentSite = env.SITE_URL;
      if (!studentSite) throw new Error("SITE_URL is not configured");
      return allowedAuthRedirect(redirectTo, { studentSite, timeclockSite: env.TIMECLOCK_SITE_URL, mediaSite: env.MEDIA_SITE_URL });
    },
  },
});
