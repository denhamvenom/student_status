import { v } from "convex/values";

// Validator-only file so convex/schema.ts does not pull in the access code (and its auth imports).

/** The Media roles a grant can hold. `none` is a revoked grant. */
export const mediaRoleValidator = v.union(v.literal("none"), v.literal("editor"), v.literal("reviewer"), v.literal("admin"));
export type MediaRole = "none" | "editor" | "reviewer" | "admin";
