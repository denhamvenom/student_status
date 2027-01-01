import { cronJobs, makeFunctionReference } from "convex/server";
import { internal } from "./_generated/api";
import { assistantRefs } from "./lib/assistantRefs";

const crons = cronJobs();
// Hourly safety net: every event already has its own end-time timer (eventArchive.scheduleEventArchive -> atEnd). The sweep only catches a lost timer and un-archives an event whose end a schedule change moved later. Two index probes, 100-row batches.
crons.interval("archive past events", { hours: 1 }, internal.eventArchive.sweep, {});
// Every 15 minutes, all day (December 28, 2026), five minutes before each quarter hour: meetings end on the quarter hour, so an end moved later shortly before still arrives before everyone is clocked out. It asks Google only for what changed, so a run with nothing new writes just its own sync record twice.
crons.cron("refresh team calendar", "10,25,40,55 * * * *", internal.calendar.refresh, {});
crons.cron("sync Zeffy donations", "0 0,1,12,13 * * *", internal.zeffyActions.scheduledRun, {});
crons.cron("extend recurring meetings", "15 10 * * *", internal.eventSeries.tick, { cursor: null });
crons.cron("delete old notifications", "30 9 * * *", internal.notifications.purgeOld, {});
crons.cron("delete old adult invitation upload records", "45 9 * * *", internal.adultBulkInvites.purgeOldBatches, {});
// Hourly; each handler acts only at its America/Chicago local hour (DST-safe): digest flush 17:00 (incl. Mentor M4/M5), R1 + Mentor M2 18:00, R2 + Mentor M3 17:00, R6 Mon 17:00, R7 Sat 10:00; R3–R5 every hour.
crons.cron("notification digest", "0 * * * *", makeFunctionReference<"mutation", Record<string, never>, null>("notificationDigest:hourly"), {});
crons.cron("notification reminders", "0 * * * *", makeFunctionReference<"mutation", Record<string, never>, null>("notificationReminders:hourly"), {});
// Hourly, but acts only at 4:00 PM America/Chicago (DST-safe), once a day: starts the volunteer eligibility sweep (frees spots of Parents who stopped qualifying), which ends by queuing tomorrow's volunteer reminders for the 5 PM summary (idempotent: reminderSentAt), plus a backup reminder run 20 minutes later. Other hours do nothing. Between sweeps, the writers that can change eligibility (family link removed, student made inactive or moved subteam, event student list changed) schedule a check of just the affected sign-ups.
crons.cron("volunteer reminders", "0 * * * *", makeFunctionReference<"mutation", Record<string, never>, null>("volunteerNotices:hourly"), {});
// Hourly; acts only at 5:00 AM and 6:00 PM America/Chicago (DST-safe): the full team spreadsheet update.
crons.cron("update team spreadsheets", "0 * * * *", makeFunctionReference<"mutation", Record<string, never>, null>("sheetExports:hourly"), {});
// Assistant keys: expiry reminders to the owning Coach (daily, idempotent) and expiring requests left waiting over 24 hours.
crons.cron("assistant key expiry reminders", "0 15 * * *", assistantRefs.sendExpiryReminders, {});
crons.cron("expire assistant requests", "20 * * * *", assistantRefs.expirePendingRequests, {});
// Hourly; looks for unusual use of each recently used assistant key (many reads, repeated refusals, many requests) and tells the owning Coach. Does nothing while assistant keys are turned off.
crons.cron("check assistant key use", "40 * * * *", assistantRefs.checkUnusualUse, {});
// Hourly; removes expired connected-app sign-in records and registered apps nobody connected within 7 days.
crons.cron("clean up connected app sign-ins", "50 * * * *", assistantRefs.cleanupConnections, {});
// Venom Media (IMPLEMENTATION.md 6.2, 6.7): aborts expired R2 upload sessions, fails and cleans up checks and team Drive copies that never finished, and retries deletes R2 did not confirm. A no-op when nothing is due; while R2 is not set up it only fails stale Drive copies.
crons.interval("abort expired media uploads", { minutes: 30 }, internal.media.uploads.sweep, {});
// Daily at 10:00 UTC (4-5 AM Chicago): deletes Timeclock command receipts older than 7 days once their command cannot apply twice (D-10).
crons.cron("delete old timeclock command receipts", "0 10 * * *", internal.timeclock.purgeCommandReceipts, {});
// Venom Media (IMPLEMENTATION.md 6.5): reads what changed in the team Drive folder and brings the index and its previews up to date. Returns at once while an update is already running. While Drive is not set up it only takes down what was indexed before, if anything.
crons.interval("update media drive index", { minutes: 10 }, internal.media.driveIndex.poll, {});
// Daily at 09:15 UTC (3-4 AM Chicago): reads the whole team Drive folder again, whatever the changes said, and deletes the rows of files removed over 7 days ago. While Drive is not set up it only takes down what was indexed before, if anything.
crons.cron("rebuild media drive index", "15 9 * * *", internal.media.driveIndex.nightly, {});
// Venom Media (IMPLEMENTATION.md 5.2): once a day at 08:30 UTC (2-3 AM Chicago), asks Meta whether the team's Page and Instagram account can still be reached. Returns at once while Meta is not set up.
crons.cron("check Meta accounts", "30 8 * * *", internal.media.metaAccounts.dailyCheck, {});
export default crons;
