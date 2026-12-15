import { env } from "../_generated/server";
import { createR2Client, loadR2Config, r2Configured, type R2Client } from "./r2";

/** The R2 client for this deployment. Throws `R2Failure("storage")` when any R2 value is unset or the cloud URL guard does not match (A-Me). */
export const r2FromEnv = (): R2Client => createR2Client(loadR2Config(env));
/** Cheap yes/no for the sweeper: true only when every R2 value is set and the guard matches. */
export const r2EnvConfigured = (): boolean => r2Configured(env);
