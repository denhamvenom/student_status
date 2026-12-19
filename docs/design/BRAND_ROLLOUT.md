# Brand alignment: VenomTime rename and phases

Sections 5 and 6 of [BRAND_ALIGNMENT.md](BRAND_ALIGNMENT.md) (status, owner decisions and open risks live there). Phases A to D are done; this file is history plus the change list.

## 5. VenomTime rename

Change (what people see):

- `apps/timeclock/index.html`: `<title>VenomTime · Denham Venom</title>`; add `theme-color` `#0b0d10`, a favicon link and the font preload.
  (Stale as of 2026-12-17: this bullet's title `VenomTime · Denham Venom` is superseded by the "Built differently" bullet below and by `docs/LANGUAGE.md` ("Header wordmark (VenomTime)"); `apps/timeclock/index.html` has `<title>VenomTime</title>`.)
- `apps/timeclock/src/main.tsx`: header `<h1>` (wordmark), footer "Denham Venom · VenomTime", and the sentences at lines 134, 339 and 364 ("Timeclock is available only to…", "…sign out of Timeclock.", "Timeclock is unavailable…").
- **Built differently (owner decision, November 30):** VenomTime gets `apps/timeclock/public/manifest.webmanifest` (name and short name "VenomTime", `theme_color` and `background_color` both `#0b0d10`, matching `index.html`), icons, and the title "VenomTime". Venom Status installs as "VenomStatus". There is still no service worker in `apps/timeclock`.
- Venom Status copy that names the other app to people: `src/copy/mentor-home-copy.ts`, `src/features/attendance-report/copy.ts`, `src/lib/operations-copy.ts`, `src/lib/report-copy.ts`, `src/PublicPages.tsx`, `src/features/operations/AttendanceOperations.tsx`. Review each hit of `rg -n Timeclock src --glob '!*.test.ts'` on its screen; do not find-and-replace.
- Docs: `AGENTS.md` overview and Timeclock section, `README.md`, `docs/LANGUAGE.md` (add: the Timeclock app is shown as "VenomTime"; update the Student shell row from "VENOM STATUS" to the wordmark), a dated entry in `docs/DECISIONS.md`, `HANDOFF.md`.

The "Keep (infrastructure and history)" and "Deferred" lists that followed here are now in [BRAND_ALIGNMENT.md](BRAND_ALIGNMENT.md) under "Guardrails".

## 6. Phases (disjoint file scopes)

Order: A first, then B and C in parallel, then D. No phase touches `convex/`, `package.json` or the lockfile.

### Phase A: tokens, fonts and headers for Venom Status (done)

Files: `src/styles.css`, `src/shadcn.css`, `src/main.tsx`, new `src/lib/prepare-typography.ts`, `index.html`, `public/sw.js`, `public/offline.html`, `public/assets/fonts/` (remove Canaith), `src/components/ui/button.tsx`, `src/components/ui/badge.tsx`, `src/components/dashboard/StatusBadge.tsx`, `src/components/dashboard/Avatar.tsx`, `src/AppShell.tsx`, `src/features/design-review/ReadinessReview.module.css`, `src/features/design-review/readinessCopy.ts`, `src/lib/ui-copy.ts`, `src/components/student-shell/StudentShell.tsx`, `StudentShell.module.css`.

Accept when:
- No `Anton` or `Canaith` in the files above; `rg Anton src/styles.css src/shadcn.css` is empty.
- Primary buttons are `#7650b7` with white text in light and dark; no gold primary button, gold focus ring or gold current-nav state remains.
- Header shows hornet + `VenomStatus` (white + gold) on a dark bar with a 1px bottom border at 360, 390, 768, 1024 and 1440px, without wrapping or overlap.
- Dark mode page / card / border are `#0b0d10` / `#111419` / `#292f38`.
- With the font request blocked, the app still renders within 1.5 s in the fallback font.
- `bun run check` passes.

Screens (light and dark, phone and desktop): sign-in, Coach Team home, Events list and one event workspace (sticky sub-navigation), Money, Student Home, Student More sheet, Parent Home, Inbox bell with a count, the avatar menu, offline page.

### Phase B: replace hardcoded Anton and gold in the remaining modules (done)

Files: every `src/**/*.module.css` and `.tsx` not listed in A that contains `Anton`, `gold-500`, `gold-600` or `#fdd023`. Anton today: `DashboardReports`, `features/operations/Operations`, `FamilyDashboard`, `Fundraising`, `StaffSetupWizard`, `SetupWizard`, `SeasonAdministration`, `PermissionWorkflow`, `FeeAdministration`, `AdultProfile`, `features/operations/FinanceOperations`, `ZeffySync`, `PublicPages`, `NewEvent`, `DriverOwnerReconciliation`, `ChargeAdministration` (all `.module.css`), `features/student-home/tiles/ActionCard.tsx`, `components/dashboard/DashboardTile.tsx`. Gold-only: `features/event-setup/EventSetup.module.css`, `features/event-setup/audience/Audience.module.css`, `FamilyOperations.module.css`, `BulkInvite.module.css`, `pwa/OfflineBanner.tsx`, `notifications/NotificationBell.tsx`.

Rules: replace `font-family: Anton, …` with `var(--font-display)` and apply the section 3 sizes; where the text is money, a table header, a label or under 13px, switch to the body font instead. Replace gold fills and selected states with the purple tokens; keep gold only for the uses in 1.4. Split by folder if two workers share this phase (`src/*.module.css` vs `src/features/**` + `src/components/**` + `src/pwa` + `src/notifications`).

Accept when: `rg -l Anton src` returns nothing; every remaining `gold` hit is a warning, banner, note or count; no heading clips or overflows its card at 360px; `bun run check` passes.

Screens: Reports, Attendance report, Fee settings, Add a fee, Season, Setup wizard (Parent) and Staff setup wizard, Permission form flow, Fundraising, New event wizard, Zeffy, public About / Privacy / Terms, Parent profile.

### Phase C: VenomTime (done)

Files: `apps/timeclock/index.html`, `apps/timeclock/src/theme.css`, `style.css`, `main.tsx`, `components/ui/button.tsx`, `apps/timeclock/public/assets/fonts/Nasalization.ttf`. Sections 1.2, 1.6, 2.4, 3, 4 and the app-side items of 5. C copies the values rather than importing from `src/`.

Accept when: tab title and header read VenomTime; no "Timeclock" remains in visible strings of `apps/timeclock/src` (identifiers and the storage namespace unchanged); headings are Nasalization; primary buttons purple; an existing signed-in device stays signed in; `bun run check:timeclock` passes.

Screens (light and dark, tablet landscape and phone): sign-in, event selection, the clock console with students in and out, PIN dialog, sign-out dialog, access-unavailable message.

### Phase D: words and documents (done)

Done: `LANGUAGE.md` wordmark rule and VenomTime strings, `DECISIONS.md` entry, this brief, `CHANGELOG.md`, release note, and Venom Status copy that names the app now says VenomTime in `src/lib` and `src/copy`. Still open: `src/PublicPages.tsx` About/Privacy/Terms wording, `src/features/attendance-report/copy.ts`, backend-provided strings, `README.md`, `AGENTS.md`, `HANDOFF.md` (integration owner).

Files: the Venom Status copy files and docs listed in section 5. Accept when each changed string was checked on its screen and `LANGUAGE.md` / `DECISIONS.md` record the wordmark and the VenomTime name.
