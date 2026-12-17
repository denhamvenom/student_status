# Release 2026-11-30: Brand alignment (VenomStatus and VenomTime)

**Status: prepared on branch `feat/brand-alignment` (phases A-C committed as `9daf709`, `8e0bda6`, `f1643b8`; phase D wording and documents follow); not merged and not deployed.** Production needs the owner's approval. The merge commit and deploy time go in the PR and HANDOFF.md after release.

(Update 2026-12-17: merged as PR #102, `d7c9b0c`, 2026-11-30. The deploy time and production checks were not recorded here or in HANDOFF.md; production state not recorded; VERIFY.)

| Item | Value |
| --- | --- |
| Convex deploy | None needed: no `convex/` or schema change |
| Frontend | Venom Status (root) and VenomTime (`apps/timeclock`) build and deploy separately |

## Scope
- Shared tokens from VenomFab: purple primary, selected and focus; gold `#f2c94c` only for the wordmark suffix, warnings and counts; dark values `#0b0d10` / `#111419` / `#292f38`; light, dark and system themes and the default (system) unchanged. Links are light purple in dark mode.
- Nasalization headings (not money, tables, buttons, chips, small text or PDFs); Canaith and Anton removed. Body font Helvetica, Arial, Segoe UI, system-ui.
- Venom Status: dark header bar with the VenomStatus wordmark; avatar menu ("Account menu") with Dark mode and Sign out; Student shell dark bar replaces the purple gradient; dark brand band on sign-in and public pages; installed-app name "VenomStatus"; service worker version bumped and font precached.
- VenomTime: same look and wordmark; no avatar menu (shared device); title and installed name "VenomTime" with a new manifest (theme and background `#0b0d10`) and icons; sign-in storage namespace unchanged, so signed-in devices stay signed in.
- Words: "Timeclock" now reads "VenomTime" where Venom Status names the app (`src/lib/operations-copy.ts`, `src/lib/report-copy.ts`, `src/copy/mentor-home-copy.ts`); `LANGUAGE.md` records the wordmark rule. `DECISIONS.md` and `docs/design/BRAND_ALIGNMENT.md` updated.

## Not changed
- Strings returned from `convex/` that say "Timeclock" (errors, the Event spreadsheet note); they need a backend sync.
- `src/PublicPages.tsx` About/Privacy/Terms wording and `src/features/attendance-report/copy.ts` still say "Timeclock" (outside phase D's file scope; integration owner to decide).
- `public/manifest.webmanifest` (Venom Status) `theme_color` is still `#461D7C`; VenomTime's is `#0b0d10`.

## Validation
Results of `bun run typecheck`, `bun run lint`, `bun run build`, `bunx vitest run --testTimeout=120000` and `cd apps/timeclock && bun run check` are recorded in the PR. No screens were opened in a browser for the phase D wording changes.

## Not visually checked
Reports, Fee settings and Add a fee, Season, Setup wizards (Parent and Staff), New event wizard, Zeffy, Fundraising, and real Student Home tiles (only fixtures were seen). Also unchecked: Nasalization glyph coverage for `$ % · ...` and accented letters, and 360px wrapping of long headings. Check these in light and dark, phone and desktop, after the preview deploy.

## Rollback
Revert the merge commit on main and redeploy the frontends. No backend, data or schema change is involved. Clients keep the new service worker shell until the next version activates, so one visit after rollback may show the new look. VenomTime's new manifest is removed by the revert; a device that installed it keeps the name until reinstalled.
