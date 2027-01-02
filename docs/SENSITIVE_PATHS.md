# Sensitive paths (Tier 3)

Changes to these paths take a Tier 3 review: an Opus correctness review plus an Opus Reviewer security review, plus the Sonnet wording/UX pass when screens change (see CLAUDE.md "Delivery, design and review"). Read [SECURITY.md](SECURITY.md) first. Env var values are never listed here, only names.

Audited on 2026-12-17 from code at origin/main 2d691bc (100 rows; test files excluded). Later merges on main were docs only (PR #122, #124). The three Venom Media M6 rows (sections 2 and 6) were added on 2026-12-24 from main at 2ee4f23. The Venom Media M7 row (section 2) was added on 2026-12-30, and the M8 row (Meta accounts) on 2026-12-31. The three M6a rows (section 6) were added on 2026-12-31 from branch `feat/media-m6a-phone-upload`, and the Venom Media line numbers that moved were corrected. The Share row (section 6) was added on 2027-01-01 from the same branch. Re-check a row before relying on a line number. Convex code reads env only through the typed `env` import from `./_generated/server`; `convex/convex.config.ts` declares every name.

## 1 Sign-in and auth (19)
| Path | What it does | Evidence |
|---|---|---|
| `convex/auth.config.ts` | Convex auth provider domain | `process.env.CONVEX_SITE_URL` :2 (one of only 3 `process.env` reads: also `tools/assistant-mcp/src/index.ts:12`, `apps/media/vite.config.ts:30`) |
| `convex/auth.ts` | Convex Auth: `parentEmail` + `developer` ConvexCredentials, Google (verified email required), redirect allow-list incl. Timeclock and Media origins | providers :11-40, `allowedAuthRedirect` :53 |
| `convex/lib/authRedirect.ts` | Allowed post-sign-in redirect origins (student, timeclock, media) | `allowedAuthRedirect` |
| `convex/http.ts` | HTTP router: `auth.addHttpRoutes`, assistant API `/assistant/v1/*`, MCP endpoint, OAuth `/register` `/authorize` `/token` `/revoke`, well-known metadata | :9-25 |
| `convex/developerSignIn.ts` | Developer persona sign-in (`available`, `consume`, `ensurePersonas`) | :21, :27, :77 |
| `convex/lib/developerSignIn.ts` | Keeps dev sign-in off prod: needs CONVEX_CLOUD_URL == hard-coded dev URL AND `DEVELOPER_SIGN_IN_ENABLED=="true"` AND key length >= min; hashed key compare | `DEVELOPER_SIGN_IN_CLOUD_URL` :6, `developerSignInEnabled` :38-42, `developerKeyMatches` :44 |
| `src/DeveloperSignIn.tsx`, `src/SignIn.tsx` | Main app sign-in UI; dev panel only under `import.meta.env.DEV` | DeveloperSignIn.tsx:10, SignIn.tsx:14-15 |
| `src/lib/authReturn.ts`, `src/LiveEntry.tsx` | OAuth return handling, code stripping, sign-in intent storage | `AUTH_RETURN_GRACE_MS` authReturn.ts:167 |
| `src/notifications/useSignOut.ts` | Sign-out clears `__convexAuth*` storage | :12, :56 |
| `convex/parentEmailAuth.ts` | Parent email invite-token and code sign-in; sends code via Resend | `consumeInvite` :98, `consumeCode` :154, `requestCode` :186, fetch :197 |
| `convex/parentInvites.ts`, `convex/lib/invitationCodes.ts`, `convex/lib/invitationIdentity.ts` | Parent invite tokens/codes and identity matching | - |
| `convex/mentorInvites.ts`, `convex/lib/adultInvitations.ts`, `convex/adultBulkInvites.ts`, `convex/bulkInvites.ts` | Mentor/adult invitations and bulk invite uploads | crons.ts:12 purge |
| `convex/lib/maintenanceAccess.ts` | Sign-in maintenance gate restricted to one configured coach email | `SIGN_IN_MAINTENANCE_COACH_EMAIL` :6; used by 7 files |
| `convex/accounts.ts` | Account / profile linking after sign-in | - |
| `convex/bootstrap.ts`, `convex/developerScenarios.ts`, `convex/developmentRehearsal.ts`, `convex/consentRehearsal.ts`, `convex/consentPdfRehearsal.ts`, `convex/reviewerRehearsal.ts`, `convex/syntheticRehearsalCleanup.ts` | Dev-only seed/rehearsal internal mutations, each guarded by CONVEX_CLOUD_URL == dev URL (cleanup also by `SYNTHETIC_REHEARSAL_CLEANUP_*`) | bootstrap.ts:14,41,71,94; developerScenarios.ts:115; syntheticRehearsalCleanup.ts:39-42 |
| `apps/media/src/SignIn.tsx`, `apps/media/src/DeveloperSignIn.tsx`, `apps/media/src/session.ts`, `apps/media/src/signOutRecord.ts`, `apps/media/src/Gate.tsx` | Venom Media sign-in, dev panel (DEV only), session storage clearing (`session.ts` also finishes interrupted sign-outs, and deletes the files shared from other apps; `signOutRecord.ts` keeps the ID of the last signed-out session for that), access gate (`Gate.tsx` also says whose the shared files are). Before anyone is known, only the address is used to mention shared files: they are not looked at | `openedByShare()` SignIn.tsx:35, DeveloperSignIn.tsx:10, session.ts:8, `clearShared` session.ts:102, `startAfterRecord()` session.ts:220, `recordSignOut()` signOutRecord.ts:43, `refuseInbox()` Gate.tsx:36 |
| `apps/media/devSignInGuard.ts`, `apps/media/vite.config.ts` | Build fails if developer sign-in code reaches the Media prod bundle | `excludeDeveloperSignIn`, `assertNoDeveloperSignInInOutput` vite.config.ts:30 |
| `apps/timeclock/src/main.tsx`, `convex/lib/timeclockPin.ts`, `convex/timeclockPinControl.ts` | Timeclock kiosk operator PIN check | `TIMECLOCK_OPERATOR_PIN` timeclockPin.ts:23; `authorizeSignOutControl` :7 |
| `scripts/setup-dev-auth.mjs` | Sets dev Convex Auth keys (JWT_PRIVATE_KEY etc.) | :12 |

## 2 Roles, permissions and backend access rules (16)
| Path | What it does | Evidence |
|---|---|---|
| `convex/lib/access.ts` | Core role/identity/per-record access | Importers: `viewer` 87 files, `audit` 74, `activeSeason` 70, `requireRole` 40, `isCoachOrTravelLead` 32, `AppUser` 29, `studentAccess` 17, `ownStudent` 10, `timeclockOperator` 4, `privateStudent` 4, `requireSeasonProfileWritable` 4, `publicStudent` 3, `identity` 2, `linkedStudents` 2; 1 each: `maybeViewer`, `operatingRole`, `grantedBackgroundActor`, `mentorStudent`, `mentorEvent`, `studentGroups`, `availableRoles`, `maybeTimeclockOperator`; `requireCoachOrTravelLead` 0 |
| `convex/lib/staffRule.ts` | `isCoachOrTravelLead` source | 3 importers |
| `convex/lib/eventVisibility.ts` | Student/parent event visibility; date-window reads and the shared per-student visibility pass for Student Home and the family Events list, and the date-window reads for the staff Events list (`seasonEventRange`, `studentEventViews`, `studentListRows`, `parentListRows`; efficiency plan P1-5). Accepted leak: `familyEventsPage` works out paging positions before the audience filter, so a Student or Parent can infer that events they may not see exist and roughly when; never their names, ids or signups | `requireStudentOrParentCanSeeEvent` 3, `eventVisibleFor` 2, `parentLinkedStudentsOrNull` 2; `seasonEventRange` 3 (`app.familyEventsPage`, `app.staffEventsPage`, `studentHome` Home reads) |
| `convex/lib/eventAudience.ts`, `convex/lib/eventAudienceRules.ts` | Event audience eligibility | `studentCanAccessEvent` 3; `resolveAudience` 9, `studentInAudience` 4 |
| `convex/lib/archivedEventAccess.ts` | Family access to archived events | `requireFamilyEventAccess` 3 |
| `convex/lib/volunteerAudience.ts` | Parent-to-volunteer-event access | `eventIsForParent` 2, `currentStudentsOfParent` 2 |
| `convex/lib/mediaAccess.ts`, `convex/mediaAccess.ts`, `convex/media/access.ts` | Media role grant (coach) and Media role checks | `requireMediaRole` 3; `setMediaRoleForAdult` :52, `setMediaRoleForStudent` :82; `me` :7 |
| `convex/lib/permissionSigningMode.ts` | Gates real consent signing to one configured deployment | `PERMISSION_REAL_SIGNING_*` :33-34; `permissionSigningPaused` 3 |
| `convex/lib/assistantOpKit.ts`, `convex/lib/assistantRun.ts` | Assistant key switch and key/scope authorization | `assistantKeysEnabled` 4 (`ASSISTANT_KEYS_ENABLED` :52); `authorizeAssistantKey` 2 |
| `convex/lib/wholeTeam.ts`, `convex/membershipSync.ts` | Whole-team membership sync (group membership drives access) | `syncWholeTeamMembership` 4 |
| `convex/lib/subteamEnrollment.ts`, `convex/studentSubteams.ts` | Subteam membership used by audience rules | - |
| `convex/lib/publicErrors.ts` | Error text returned to clients (leak surface) | - |
| `apps/media/src/access.ts`, `apps/media/src/accessRefusal.ts`, `apps/media/src/NoAccess.tsx` | Media client-side role routing (UI only, backend enforces) | - |
| `convex/media/posts.ts`, `events.ts`, `graphicTemplates.ts`, `convex/lib/mediaPost.ts`, `mediaFill.ts`, `graphicLayers.ts` | Media posts and graphic templates: only the author changes a post or opens it as it stands; a Reviewer reads the copy that was sent (`review.ts`) and plays its video while it is still of the current revision; Students never get Mentors-only events; only Reviewers and up save templates; a post keeps a Student author's subteam | `ownPost` posts.ts:133, read rules `get` :329 (author only) and `previewKey` :385, `teamLabel` :146; `canSeeEvent` events.ts:18; `save` graphicTemplates.ts:91; `sendCheck` mediaPost.ts:105 |
| `convex/media/review.ts`, `calendar.ts`, `notifications.ts` | Media review decisions, calendar and bell: Reviewers and up decide; a person approves their own post only when their stored account role is Coach or Mentor (audited as selfApproved), and nobody requests changes on or rejects their own; Students never get a post or a note about an event they may not see; an Editor sees only a few facts of others' posts on the calendar; a person reads only their own notices. Accepted leak: the review queue pages before the event filter, so a Student Reviewer can tell from a short page that a hidden post exists, roughly when it was sent, and its subteam; never its title, author or id. Accepted leak: `calendar.range` sets `truncated` before the event rule, so any Student with a Media role can work out how many posts are hidden from them and roughly when they are planned or scheduled; never title, author or id (calendar.ts `truncated` :84, event rule :74) | `requireMediaRole` in every public function; `maySeePostEvents` and `historyFor` review.ts, `maySelfApprovePost`; `limitedEntry` calendar.ts; `shownAbout` notifications.ts |
| `apps/media/src/compose/`, `apps/media/src/graphicEditor/` | Media New post and graphic editor screens: send post content, ask for video preview addresses, upload finished graphics (backend enforces) | compose/Editor.tsx:100, graphicEditor/server.ts:32 |

## 3 Secrets and env, names only (20)
| Path | What it does | Evidence |
|---|---|---|
| `convex/convex.config.ts` | Single declaration of every deployment env var | :6-66 |
| `convex/lib/developerSignIn.ts` | `DEVELOPER_SIGN_IN_ENABLED`, `DEVELOPER_SIGN_IN_KEY` (secret), `CONVEX_CLOUD_URL` | :39-41, :45 |
| `convex/calendar.ts`, `convex/calendarState.ts`, `convex/eventCalendar.ts` | `TIMECLOCK_CALENDAR_ID`, `TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL`, `TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY` (secret); `STUDENT_STATUS_CALENDAR_WRITE_ENABLED` | calendar.ts:14-16, calendarState.ts:59, eventCalendar.ts:62,63,68,70,114 |
| `convex/sheetExports.ts`, `convex/sheetExportActions.ts`, `convex/sheetArchiveActions.ts` | `GOOGLE_SHEETS_EXPORT_ENABLED`; `GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL` / `_PRIVATE_KEY` (secret) | sheetExports.ts:28,29,516, sheetExportActions.ts:48,156, sheetArchiveActions.ts:22 |
| `convex/lib/parentInviteEmail.ts` | `PARENT_INVITE_EMAIL_ENABLED`, `RESEND_API_KEY` (secret), `PARENT_INVITE_EMAIL_FROM`, `PARENT_INVITE_EMAIL_REPLY_TO`, `PARENT_INVITE_APP_ORIGIN`, `SITE_URL` | :7-11, :18 |
| `convex/zeffy.ts`, `convex/zeffyActions.ts` | `ZEFFY_API_KEY` (secret) | zeffy.ts:19,32,47,64; zeffyActions.ts:40 |
| `convex/push.ts`, `convex/pushNode.ts` | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (secret), `VAPID_SUBJECT` | push.ts:20,181; pushNode.ts:42 |
| `convex/lib/timeclockPin.ts` | `TIMECLOCK_OPERATOR_PIN` (secret) | :23 |
| `convex/lib/maintenanceAccess.ts` | `SIGN_IN_MAINTENANCE_COACH_EMAIL` | :6 |
| `convex/lib/permissionSigningMode.ts` | `PERMISSION_REAL_SIGNING_ENABLED`, `PERMISSION_REAL_SIGNING_CLOUD_URL`, `CONVEX_CLOUD_URL` | :32-34 |
| `convex/syntheticRehearsalCleanup.ts` | `SYNTHETIC_REHEARSAL_CLEANUP_ENABLED`, `_CLOUD_URL`, `CONVEX_CLOUD_URL` | :39, :41, :42 |
| `convex/auth.ts` | `SITE_URL`, `TIMECLOCK_SITE_URL`, `MEDIA_SITE_URL` | :51, :53 |
| `convex/assistantMcp.ts`, `convex/assistantOAuthHttp.ts`, `convex/lib/assistantOpKit.ts`, `convex/lib/assistantRun.ts` | `SITE_URL` + `CONVEX_SITE_URL`; `ASSISTANT_KEYS_ENABLED`; `CONVEX_CLOUD_URL` | assistantMcp.ts:104; assistantOAuthHttp.ts:22,128; assistantOpKit.ts:52; assistantRun.ts:75 |
| `convex/bootstrap.ts`, `convex/developerScenarios.ts`, `convex/developmentRehearsal.ts`, `convex/consentRehearsal.ts`, `convex/consentPdfRehearsal.ts`, `convex/reviewerRehearsal.ts`, `convex/permissions.ts` | `CONVEX_CLOUD_URL` dev/prod guards | bootstrap.ts:14,41,71,94; developerScenarios.ts:115; developmentRehearsal.ts:32,92; consentRehearsal.ts:17,64; consentPdfRehearsal.ts:15; reviewerRehearsal.ts:21; permissions.ts:51 |
| (declared, never read) | `PRODUCTION_BOOTSTRAP_ENABLED`, `PRODUCTION_BOOTSTRAP_CLOUD_URL` are declared but no code in `convex/` reads them | convex.config.ts:11-12; grep: 0 reads |
| (library-read, not in repo code) | `@convex-dev/auth` and the Google provider read `JWT_PRIVATE_KEY`, `JWKS`, `AUTH_GOOGLE_*` from the deployment; only `JWT_PRIVATE_KEY` is named in the repo | scripts/setup-dev-auth.mjs:12 |
| `tools/assistant-mcp/src/client.ts`, `tools/assistant-mcp/src/index.ts` | `VENOM_STATUS_URL`, `VENOM_STATUS_ASSISTANT_KEY` (secret, `vsk_` + 64 hex) | client.ts:17-18; `readConfig(process.env)` index.ts:12 |
| `src/main.tsx`, `src/App.tsx`, `apps/timeclock/src/main.tsx`, `apps/media/src/main.tsx` | `VITE_CONVEX_URL` is the only `VITE_` var (no secret-looking name exists). Other `import.meta.env` reads are DEV/PROD only | src/main.tsx:21,23-26; src/App.tsx:127,129; AppShell.tsx:113; DeveloperSignIn.tsx:10; SignIn.tsx:14-15; StudentShell.tsx:71; StudentHomePreview.tsx:16; VolunteerStaffPreview.tsx:18; pwa/register.ts:9; timeclock main.tsx:46,363,365; media main.tsx:22, devSignInGuard.ts:8, DeveloperSignIn.tsx:10, SignIn.tsx:8, pwa/register.ts:27 |
| `apps/media/vite.config.ts` | Build-time `VITE_CONVEX_URL`, `MEDIA_R2_HOST` (CSP header pin), `MEDIA_KILL_SWITCH` | :26, :30 |
| `.gitignore`, `.env.example`, `apps/media/.env.example`, `apps/timeclock/.env.example` | Secret ignore rules; templates list only `VITE_CONVEX_URL`, `CONVEX_DEPLOYMENT`, `MEDIA_R*` | - |

## 4 Money (7)
| Path | What it does | Evidence |
|---|---|---|
| `convex/finance.ts`, `convex/financeOperations.ts`, `convex/financialSources.ts`, `convex/lib/money.ts` | Core ledger, sources, money math | - |
| `convex/feeDefinitions.ts`, `convex/feePayments.ts`, `convex/chargeAdmin.ts` | Fees, payments, charges | - |
| `convex/zeffy.ts`, `convex/zeffyActions.ts`, `convex/lib/zeffy.ts`, `convex/lib/zeffyDigest.ts`, `convex/lib/zeffyLinks.ts` | Zeffy donation import (`https://api.zeffy.com/api/v1`); the recorded-payment digest that lets a check skip unchanged payments, and the fundraiser-link key lookup that finds a page's student | zeffyActions.ts:7,45; cron crons.ts:9 |
| `convex/financeAdmin.ts`, `financeDetails.ts`, `financeExport.ts`, `financeChangeBackfill.ts`, `financeReportMaintenance.ts`, `financialAllocation.ts`, `financialOperationsWorker.ts`, `paymentAdministration.ts`, `feeBulk.ts`, `feeBulkWorker.ts`, `feeMappingWorker.ts`, `feePriorities.ts`, `feePriorityWorker.ts`, `historicalFinancialCorrections.ts`, `withdrawals.ts` (all under `convex/`) | Finance admin, export, allocation, bulk fee workers, payment admin, historical corrections, withdrawal refunds | - |
| `convex/fundraisers.ts`, `convex/fundraiserLinks.ts`, `convex/fundraiserPosting.ts`, `convex/lib/fundraisingMath.ts` | Fundraisers and team money lines | `src/TeamMoney.tsx` uses `api.fundraisers` |
| `convex/lib/` money helpers: financeChanges, financeRow, financeRows, financeSummaries, financialAllocation, financialSources, financialWithdrawal, feeBulkMoney, feeDefinitions, chargeCorrection, chargeObligation, seasonFinance, seasonTransitionFinance | Money helpers | - |
| `src/TeamMoney.tsx`, `PaymentAdministration.tsx`, `ChargeAdministration.tsx`, `FinanceExport.tsx`, `FeePaymentImport.tsx`, `FundraiserLinks.tsx`, `Fundraising.tsx`, `HistoricalFinancialCorrections.tsx`, `WithdrawnEventFee.tsx`, `CoachFinanceTable.tsx` (all under `src/`) | Money UIs | - |

## 5 Personal data: minors, contact, health, emergency, parent links, exports (14)
| Path | What it does | Evidence |
|---|---|---|
| `convex/schema.ts` | All PII tables (students, appUsers, consent profiles, permission drafts) | - |
| `convex/permissions.ts`, `permissionsV2.ts`, `consentProfileV2Schema.ts`, `lib/consentSnapshot.ts`, `lib/consentSnapshotV2.ts`, `permissionVersions.ts` (under `convex/`) | Consent forms incl. medical/emergency fields | grep medical/allerg/emergency hits |
| `convex/lib/healthRows.ts`, `convex/sheetData/health.ts`, `convex/sheetKinds/health.ts`, `convex/sheetData/eventTravelEmergency.ts`, `convex/sheetKinds/eventTravelEmergency.ts` | Health / travel-emergency rows for exports (gated by the `healthExport` flag on AppUser) | access.ts:36,46,105 |
| `convex/sheetData/` studentRoster, adultRoster, drivers, shirtSizes, readiness, attendance, event, eventFees, money (+ matching `convex/sheetKinds/*`) | Roster/contact/driver exports to Google Sheets (directory: every file qualifies) | - |
| `convex/coachRoster.ts`, `historicalRoster.ts`, `profileSetup.ts`, `adultProfile.ts`, `coachProfileEdit.ts`, `lib/profileCorrections.ts`, `lib/contactEntry.ts`, `lib/contactValidation.ts`, `shared/contact-format.ts` | Student/adult profile and contact data | - |
| `convex/coachHome.ts` | Coach Home lookups, Coach only: `whoIsHere` returns at most five short names of students (minors) clocked in now; `summary` returns counts, event facts and volunteer totals | `requireCoachHome`, `shortName`, `summary`, `whoIsHere` |
| `convex/seasonFamilyLinks.ts`, `convex/lib/seasonFamilyLinks.ts`, `convex/familyLinkSeasonMigration.ts` | Parent-student links per season | - |
| `convex/subteamAttendance.ts`, `convex/lib/subteamAttendance.ts` | Subteam attendance (added 2026-12-30): a student's own or a linked student's counts, the Coach's per-group list of students (minors) with their attendance, and the Coach's correction of which groups a meeting was for | `student` (`studentAccess`), `overview`, `meetings`, `setMeetingSubteams` (Coach only) |
| `convex/travel.ts`, `convex/rooms.ts`, `convex/lib/transportation.ts` | Travel, rooming, drivers (minors' locations) | - |
| `convex/setupWizard.ts`, `firstRegistration.ts`, `studentHome.ts`, `app.ts`, `workflowSummaries.ts`, `admin.ts` (under `convex/`) | Wizards and home queries returning PII | medical/emergency grep hits |
| `convex/retentionReview.ts`, `convex/retentionSchema.ts`, `convex/lib/retention.ts` | Data-retention review / deletion | - |
| `convex/volunteer.ts`, `convex/volunteerStaff.ts`, `convex/lib/volunteerData.ts`, `convex/lib/volunteerSlots.ts`, `convex/lib/volunteerUpcoming.ts` | Volunteer sign-ups (parent names/contact) | `src/features/volunteer` uses `api.volunteer`, `api.volunteerStaff` |
| `convex/media/directory.ts` | Media contact directory (`list`, `search`, `upsert`, `archive`, `verify`) | :59-287 |
| `src/lib/field-trip-pdf.ts`, `src/ConsentProfileV2Form.tsx`, `src/CoachStudentRecord.tsx`, `src/lib/adult-invite-csv.ts`, `shared/adult-invite-rows.ts` | Client PII rendering, consent PDF, CSV import | - |

## 6 Uploads and file storage (11)
| Path | What it does | Evidence |
|---|---|---|
| `convex/permissionsV2Pdf.ts` | Stores/reads consent PDFs in Convex storage with SHA-256 | `ctx.storage.store` :24, `.get` :50,65,77 |
| `convex/permissionsV2.ts` | PDF storage IDs + access validator | :19, :100 |
| `convex/firstRegistration.ts`, `src/FirstRegistration.tsx` | FIRST QR image upload URL + storage URL | `createQrUploadUrl` :76, `ctx.storage.getUrl` :74 |
| `src/SecurePermissionPdf.tsx` | Client PDF fetch/display | - |
| `convex/adultBulkInvites.ts` | CSV upload batch records (purged daily) | crons.ts:12 |
| `convex/lib/r2.ts`, `r2Env.ts`, `mediaUpload.ts`, `videoCheck.ts`, `videoObjectCheck.ts`, `convex/media/uploads.ts`, `uploadCheck.ts`, `apps/media/src/upload/multipart.ts` | Private R2 video upload; env `MEDIA_R2_ACCOUNT_ID`, `MEDIA_R2_BUCKET`, `MEDIA_R2_ACCESS_KEY_ID`, `MEDIA_R2_SECRET_ACCESS_KEY` (secret), `MEDIA_R2_CLOUD_URL` | convex.config.ts `MEDIA_R2_*` |
| `convex/media/drive.ts`, `driveIndex.ts`, `library.ts`, `libraryNode.ts`, `uploads.ts`, `uploadCheck.ts`, `convex/lib/mediaSpec.ts`, `mediaLibrary.ts`, `driveThumbnail.ts` | Team Drive copies and the index of the Drive folder with its previews (read-only service account, folder scope) and picture checks; env `MEDIA_DRIVE_ID`, `MEDIA_DRIVE_SA_EMAIL`, `MEDIA_DRIVE_SA_KEY` (secret), `MEDIA_DRIVE_TEST_FOLDER_ID`, `MEDIA_DRIVE_SCOPE`, `MEDIA_DRIVE_TEAM_CLOUD_URL` | `loadDriveConfig`, `openFile` and `openEntry` scope check; `library.snapshot`, `uploadVariant`; `driveIndex.run` |
| `convex/media/library.ts` (finished graphics, video preview), `apps/media/src/graphics/` | Finished graphics come in as bytes under the saved-picture limits, after the browser takes metadata out; strict JPEG check; short-lived signed video preview address | `uploadGraphic` library.ts:154, `requireGraphic` :756, `videoPreview` :252; `stripMetadata` graphics/strip.ts:9, called engine.ts:114 |
| `apps/media/src/upload/liveUploads.ts`, `phoneUploads.ts`, `phoneStore.ts`, `multipart.ts` | Photos and videos from a person's device: one store per page; a new upload names the person it is for; signing out, or another person signing in, stops every upload and forgets the saved video hashes; a video is sent as it is | `stopAll` liveUploads.ts:41, `sawUser` :25; `pickedHere` phoneUploads.ts:128, `startsLikeVideo` :174, `sendPhoto` :263, `onStopAll` :401 |
| `apps/media/src/share/inboxStore.ts`, `inboxOwner.ts`, `inbox.ts`, `useInbox.ts`, `SharedFiles.tsx`, `apps/media/src/routes/ComposeShared.tsx` | Files shared from other Android apps, kept on the phone for up to an hour: one person's files are never shown to, or uploaded for, another; signing out, losing access, or another person signing in deletes them, and nothing reads them until that is done. Add takes only the files that were on the screen. A file that only says it is a video is not played. The service worker writes them (`public/sw.js`), and its names and limits must match `inboxStore.ts` | `openedByShare` inboxStore.ts:17, `inInbox` :62, `clearInbox` :104, `whenCleared` :119; `give` inboxOwner.ts:21, `inboxOf` :45, `refuseInbox` :54; `readInbox` inbox.ts:33, `takeInbox` :41, `emptyInbox` :49, `removeFromInbox` :55 |
| `apps/media/src/compose/incoming.ts`, `phoneFiles.ts`, `arriving.ts`, `PhoneButtons.tsx`, `PhoneUnfinished.tsx` | Choosing files on the device, handing them to New post (only a name goes on the history entry; signing out drops the files), following each upload, and removing an unfinished video | `openComposeFromPhone` incoming.ts:23, `onStopAll` :21; `takeChosen` PhoneButtons.tsx:13 |
| `apps/media/src/graphics/engine.ts`, `photo.ts`, `jobs.ts` (with `strip.ts`) | Removes photo data: a phone photo is drawn again and encoded anew on the device, then metadata is stripped, and a picture the server would refuse never leaves | `phoneJpeg` engine.ts:44, `encode` :102; `phoneFrame` photo.ts:35; job `phone` jobs.ts:17; sent at phoneUploads.ts:272-278 |

## 7 External publishing and outbound (8)
| Path | What it does | Evidence |
|---|---|---|
| `convex/lib/googleAuth.ts`, `convex/lib/calendarAuth.ts` | Google service-account token exchange | googleAuth.ts:31; `serviceToken` 2 importers |
| `convex/eventCalendar.ts`, `calendar.ts`, `eventSeries.ts`, `eventSeriesCalendar.ts` (under `convex/`) | Google Calendar read/write (write only on prod + flag) | eventCalendar.ts:63 `writeEnabled`; fetch eventCalendar.ts:171-516, eventSeriesCalendar.ts:46-409, eventSeries.ts:724,780 |
| `convex/media/meta.ts`, `metaAccounts.ts`, `convex/lib/metaConfig.ts` | Venom Media's Meta accounts (M8): the only calls to `graph.facebook.com` (token in the header only, no redirects, mapped failures), the daily health check, Admin "Check now" and the Settings status (an Editor gets each platform's state only). The development deployment refuses the team's real accounts by its address, whether developer sign-in is on or not. Publishing to a platform needs a passed check ("ok") for the account set now; the team's pause switch is not part of that, so M9 checks it itself. Env `MEDIA_FB_PAGE_ID`, `MEDIA_IG_USER_ID`, `META_SYSTEM_USER_TOKEN` (secret), `META_APP_SECRET` (secret), `MEDIA_PUBLISH_CLOUD_URL` | `loadMetaConfig`, `publishingAllowed`; `metaRead`, `withPageToken`; `platformMayPublish`, `status`, `recheck`; crons.ts `check Meta accounts` |
| `convex/lib/googleSheets.ts`, `sheetExports.ts`, `sheetExportActions.ts`, `sheetExportData.ts`, `sheetArchive.ts`, `sheetArchiveActions.ts`, `lib/sheet*.ts`, `lib/driveLinks.ts` | Google Sheets/Drive team reports (hourly) | googleSheets.ts:45; crons.ts:19 |
| `convex/parentEmailAuth.ts`, `parentInviteEmail.ts`, `adultInviteEmail.ts`, `adminContact.ts`, `coachContact.ts`, `lib/parentInviteEmail.ts` | Resend email (`https://api.resend.com/emails`) | parentEmailAuth.ts:197, parentInviteEmail.ts:88, adultInviteEmail.ts:104, adminContact.ts:120, coachContact.ts:124 |
| `convex/pushNode.ts`, `push.ts`, `lib/pushEndpoint.ts`, `lib/notify.ts` | Web push (`web-push`, node action) | pushNode.ts:1-2,59 |
| `convex/zeffyActions.ts` | Zeffy API pull | :7, :45 |
| `wrangler.jsonc`, `apps/timeclock/wrangler.jsonc`, `apps/media/wrangler.jsonc`, `public/_headers`, `apps/timeclock/public/_headers`, `apps/media/headers.ts` | Cloudflare deploy config and security headers/CSP | - |

## 8 Service workers and PWA (4)
| Path | What it does | Evidence |
|---|---|---|
| `public/sw.js`, `public/manifest.webmanifest`, `public/offline.html` | Main app service worker | registered src/pwa/register.ts:15 |
| `src/pwa/` (all files), `appBuild.ts` | Registration, update message and Refresh, install, the build id in index.html and `build.json` | register.ts:9 PROD only; vite.config.ts `appBuild()` |
| `apps/media/public/sw.js`, `killSwitchSw.js`, `pwaBuild.ts`, `apps/media/src/pwa/` (all files), `apps/media/public/manifest.webmanifest` | Media service worker, kill switch build. `sw.js` also receives shared files (`POST /share`, which any website can send) and always answers with a redirect, also when the phone's storage doesn't answer | vite.config.ts:30 `MEDIA_KILL_SWITCH`; `sortShare` sw.js:121, `receiveShare` :143, `keepShare` :158, `dropExpired` :166, `openInbox` :180 |
| `apps/timeclock/public/manifest.webmanifest` | Timeclock manifest (no service worker on main) | - |

## 9 Crons, scheduled jobs and internal mutations on sensitive data (6)
| Path | What it does | Evidence |
|---|---|---|
| `convex/crons.ts` | 19 jobs: event archive (hourly), calendar refresh, Zeffy sync, series extend, notification purge, adult-invite purge, digest/reminders/volunteer reminders (hourly), Sheets update (hourly), 4 assistant jobs (expiry reminders, expire requests, unusual-use check, connection cleanup), media upload sweep (30 min), Timeclock command receipt purge (daily), Media Drive index (every 10 min, and a full rebuild nightly), Meta account check (daily) | :7-37 |
| `convex/timeclock.ts` (`purgeCommandReceipts`) | Daily purge of Timeclock command receipts (D-10): older than 7 days and only when the command can no longer apply twice (its session is closed or gone, or the command kind is idempotent without a receipt); bounded self-continuing batches | crons.ts:30 |
| `convex/eventArchive.ts`, `notificationDigest.ts`, `notificationReminders.ts`, `volunteerNotices.ts`, `notifications.ts` (under `convex/`) | Scheduled targets (archive, notification sends) | crons.ts:7,11,14,15,17 |
| `convex/feeBulkWorker.ts`, `feeMappingWorker.ts`, `feePriorityWorker.ts`, `financialOperationsWorker.ts` (under `convex/`) | Scheduled money workers | - |
| `convex/seasonTransition.ts`, `seasonTransitionReview.ts`, `seasonConfirmation.ts`, `subteamMigration.ts`, `historicalCorrections.ts`, `timeclockHistoryImport.ts` (under `convex/`) | Bulk data migrations / transitions | - |
| `convex/lib/attendanceReports.ts`, `convex/lib/attendanceTotals.ts`, `convex/attendanceReportMaintenance.ts`, `convex/attendanceOperations.ts`, `convex/requiredMeetings.ts`, `convex/lib/requiredChoice.ts` | Attendance projections and the per-student totals behind the Attendance spreadsheet (scheduled rebuild and fill workers); `setRequiredFor` in `attendanceOperations.ts` and `setRequiredChoiceFor` in `requiredMeetings.ts` change everyone's required attendance, and so can `setMeetingSubteamsFor` in `subteamAttendance.ts` | `continueSession`, `continueSeason`, `continueStudentTotals` |

## 10 Assistant and connector surfaces (8)
| Path | What it does | Evidence |
|---|---|---|
| `convex/assistantHttp.ts` | Bearer-key HTTP API `/assistant/v1/{whoami,operations,run,requests/}` | http.ts:11-14 |
| `convex/assistantMcp.ts` | Hosted MCP endpoint (POST only; origin check) | http.ts:16-18; :104 |
| `convex/assistantOAuth.ts`, `convex/assistantOAuthHttp.ts` | OAuth for the Claude connector: register, authorize/consent, token (`vsa_`/`vsr_`), revoke, redirect allow-list | http.ts:19-25; assistantOAuth.ts:40-41,69,102-426 |
| `convex/assistantKeys.ts` | Coach key create/renew/revoke/pause, approval queue, `runRead`/`runWrite`/`executeApproved` | :155-809 |
| `convex/lib/assistant*.ts` (Alerts, Audit, ContactMask, EventOps, EventReadOps, FeesOps, FundsOps, History, KeyValidators, ListOps, OpKit, Operations, Refs, RosterOps, Run, SeriesOps, TimeclockOps, Times, VolunteerOps), `convex/lib/timeclockReads.ts` | Operation registry, scopes, audit, alerts; FeesOps/FundsOps touch money, RosterOps touches PII; EventReadOps sends typed signup answers (ContactMask hides phone numbers and emails); SeriesOps tells families and can cancel meetings; TimeclockOps starts VenomTime events and reads clock times (timeclockReads) | - |
| `shared/assistant-keys.ts` | Contract: API prefix, `vsk_` format, categories, levels, sensitive categories, confirmation modes, limits | :58-144 |
| `tools/assistant-mcp/` (all files) | Local stdio MCP client for the key API | client.ts:14-25 (https enforced) |
| `src/features/assistant-keys/` | Coach UI for keys and approvals | - |
