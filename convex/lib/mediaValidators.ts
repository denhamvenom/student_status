import { v } from "convex/values";

// Validator-only file so convex/schema.ts does not pull in the access code (and its auth imports).

/** The Media roles a grant can hold. `none` is a revoked grant. */
export const mediaRoleValidator = v.union(v.literal("none"), v.literal("editor"), v.literal("reviewer"), v.literal("admin"));
export type MediaRole = "none" | "editor" | "reviewer" | "admin";

/** The six directory groups (IMPLEMENTATION.md 4, `directoryOrgs.category`). Keep in step with DIRECTORY_CATEGORIES in mediaFields.ts. */
export const directoryCategoryValidator = v.union(v.literal("first"), v.literal("teams"), v.literal("sponsors"), v.literal("companies"), v.literal("schools"), v.literal("media"));
