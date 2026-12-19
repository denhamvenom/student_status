# Brand alignment: VenomStatus and VenomTime

Implementation brief, November 30, 2026. **Status: phases A to D done on `feat/brand-alignment` (not released); where the build differs from this brief, the notes below and `docs/DECISIONS.md` win.** Goal: Venom Status and the Timeclock app (renamed **VenomTime**) share the look of VenomFab and VenomParts. Source of the shared values: VenomFab `src/styles/tokens.css`, `src/styles/framework.css`, `src/styles/app.css`, `src/styles/manufacturing.css`, `src/navigation/prepare-typography.ts`, `index.html` (framework 4.3.0). Contrast figures below were calculated (WCAG 2.x relative luminance); nothing here has been checked on a screen yet.

(Stale as of 2026-12-17: "not released" and "nothing here has been checked on a screen yet" are out of date. Brand alignment was released on 2026-11-30: see [RELEASE_2026-11-30_BRAND_ALIGNMENT.md](../releases/RELEASE_2026-11-30_BRAND_ALIGNMENT.md) and [CHANGELOG.md](../../CHANGELOG.md). VenomFab and VenomParts are sibling repos, so the VenomFab source files named above cannot be checked from this repository.)

## Where each section lives

The section numbers below are cited from code comments ("docs/design/BRAND_ALIGNMENT.md section 3", "section 1.2", "section 4"); they are unchanged.

| Section | File |
|---|---|
| §0 Owner decisions; Guardrails (from §5); §7 Open risks and questions | this file |
| §1 Tokens (§1.1 shared values and naming trap, §1.2 mapping onto our tokens, §1.3 sizes, §1.4 gold, §1.5 contrast, §1.6 fonts and loading) | [BRAND_TOKENS.md](BRAND_TOKENS.md) |
| §2 Headers; §3 Typography; §4 Cards, chips and stripes | [BRAND_COMPONENTS.md](BRAND_COMPONENTS.md) |
| §5 VenomTime rename (change list); §6 Phases A to D (done) | [BRAND_ROLLOUT.md](BRAND_ROLLOUT.md) |

## 0. Owner decisions (fixed)

- Theme behavior stays as it is today: light, dark and system options remain, and the current default is not changed (`ThemeProvider defaultTheme="system"` in both apps). Dark mode matches VenomFab closely.
- Header wordmark reads `VenomStatus` / `VenomTime`: "Venom" white (ink on a light surface), suffix gold. Every other string keeps "Venom Status" per `docs/LANGUAGE.md`.
- Primary button and selected state become purple, matching VenomFab.
- Headings move to Nasalization.

VenomFab's own rule "every VenomApps surface is dark-only" does **not** apply here; the first decision above overrides it. Light values in this brief are derived, because VenomFab has none.

## Guardrails (from §5 VenomTime rename)

Keep (infrastructure and history): folder `apps/timeclock`, package `@denham-venom/timeclock`, Worker `denham-venom-timeclock`, scripts `dev:timeclock` / `check:timeclock` / `cloudflare:timeclock`, `convex/timeclock*.ts` and all function and table names, the auth `storageNamespace` `timeclock:${convexUrl}` (changing it signs every device out), CSS prefix `tc-`, the domain, `docs/TIMECLOCK_*.md` file names, `docs/releases/`.

Deferred (needs a backend sync, so the integration owner decides): strings returned from `convex/` that say "Timeclock" (errors, the Event spreadsheet note "more than one Timeclock session" in `convex/sheetKinds/event.ts` and its row in `docs/LANGUAGE_SPREADSHEETS.md`).

## 7. Open risks and questions

(Stale as of 2026-12-17: R1 to R6 and R11 are resolved. Evidence: `docs/DECISIONS.md` section "Brand alignment (November 30, 2026)" records the dark Student shell bar (R1), the dark brand band for sign-in and public pages (R2), gold `#f2c94c` reserved for the wordmark, warnings and counts (R3), the system-stack body font (R5) and the avatar menu (R6); R4 is built as `--venom-input-border` in `src/styles.css`; R11 is done because LANGUAGE.md now uses the wordmark for the Student shell. R7, R8 and R10 have no recorded check; R9 was an audit item for phase A.)

- **R1 Student Home was approved with a purple gradient header and sidebar** (October 26-27 decision). Section 2.3 replaces them with the neutral dark bar so all apps match. Confirm, or keep the gradient in light mode only.
- **R2 Wordmark on a light surface.** Gold on white is 1.59:1. This brief keeps the wordmark on dark surfaces only (header bar; give the sign-in and public pages a dark brand band). If it must sit on light, the suffix needs `#8a6500` (5.33:1), which is not the brand gold. Owner call.
- **R3 Gold value.** VenomFab gold is `#f2c94c`; ours is `#fdd023` and the hornet PNGs differ slightly in tone (same mark). This brief moves `--gold-500` to `#f2c94c` and keeps our logo files. Icons and `manifest.webmanifest` `theme_color` (`#461D7C`) are left alone.
- **R4 Input and card borders in dark.** VenomFab's `#343b46` input border is 1.53:1 against its fill, below the 3:1 expected for a control boundary. This brief uses `#6b7686` (3.75:1) for input borders only, a small deviation from VenomFab.
- **R5 Body font.** VenomFab ships Helvetica Neue files; their license for our apps is not established, so we use a system stack. The built stack puts Helvetica and Arial first, so Windows shows Arial and Apple devices Helvetica; Segoe UI is the next fallback.
- **R6 Avatar menu** moves Dark mode and Sign out behind one more tap for staff and Parents. Fallback in 2.2.
- **R7 Nasalization glyphs.** Coverage of `$ % · … — ’` and accented letters was not verified. Missing glyphs fall back per character and look uneven; check "What's left", "{name}'s profile" and countdown tiles.
- **R8 Width.** Long headings (Parent pages with a student's name, "Waiting for Coach or Travel Lead approval") will wrap more than in Anton. Check at 360px.
- **R9 `--primary` / `--secondary` swap** silently recolors every `variant="secondary"` button and `bg-secondary` utility. Audit usages in phase A.
- **R10 Service worker.** Clients keep the old shell until the new `VERSION` activates; a mixed state (new CSS, cached old font list) is possible for one visit.
- **R11 `LANGUAGE.md`** lists "VENOM STATUS" for the Student shell and says "Use VENOM STATUS where the design uses capitals". The wordmark decision supersedes the header use only; phase D records it.
