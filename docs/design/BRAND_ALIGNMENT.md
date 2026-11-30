# Brand alignment: VenomStatus and VenomTime

Implementation brief, November 30, 2026. **Status: phases A to D done on `feat/brand-alignment` (not released); where the build differs from this brief, the notes below and `docs/DECISIONS.md` win.** Goal: Venom Status and the Timeclock app (renamed **VenomTime**) share the look of VenomFab and VenomParts. Source of the shared values: VenomFab `src/styles/tokens.css`, `src/styles/framework.css`, `src/styles/app.css`, `src/styles/manufacturing.css`, `src/navigation/prepare-typography.ts`, `index.html` (framework 4.3.0). Contrast figures below were calculated (WCAG 2.x relative luminance); nothing here has been checked on a screen yet.

## 0. Owner decisions (fixed)

- Theme behavior stays as it is today: light, dark and system options remain, and the current default is not changed (`ThemeProvider defaultTheme="system"` in both apps). Dark mode matches VenomFab closely.
- Header wordmark reads `VenomStatus` / `VenomTime`: "Venom" white (ink on a light surface), suffix gold. Every other string keeps "Venom Status" per `docs/LANGUAGE.md`.
- Primary button and selected state become purple, matching VenomFab.
- Headings move to Nasalization.

VenomFab's own rule "every VenomApps surface is dark-only" does **not** apply here; the first decision above overrides it. Light values in this brief are derived, because VenomFab has none.

## 1. Tokens

### 1.1 Shared values copied from VenomFab

| Purpose | VenomFab token | Value |
|---|---|---|
| Team purple (deep) | `--venom-team-purple` | `#461d7c` |
| Primary purple | `--venom-purple` | `#7650b7` |
| Strong purple (spinners, chart) | `--venom-purple-strong` | `#8a61cc` |
| Selected/hover fill | `--venom-purple-soft` | `rgb(118 80 183 / 15%)` |
| Gold | `--venom-gold` | `#f2c94c` |
| Page | `--color-background` | `#0b0d10` |
| Card | `--color-surface` | `#111419` |
| Popover, input fill | `--color-surface-raised` | `#171b21` |
| Muted fill | `--color-surface-high` | `#1d222a` |
| Text | `--color-foreground` | `#f3f4f6` |
| Muted text | `--color-muted` | `#929aa6` |
| Border / strong border / input border | `--color-border` / `-strong` / `--color-input` | `#292f38` / `#3a424e` / `#343b46` |
| Focus ring | `--color-focus`, `--ring` | `#9b75db` (built: `--venom-focus` is `#7650b7` in light and `#9b75db` in dark) |
| Success / warning / danger / info | `--color-success` … | `#54d494` / `#f2c94c` / `#ff6f7c` / `#4981e5` (info as text: `#7aa7ff`) |
| Radii (plain CSS) | `--radius-sm/md/lg/xl` | 7 / 9 / 12 / 14px; shadcn `--radius: 0.625rem` |
| Shadows | `--shadow-card` / `--shadow-popup` | `0 8px 24px rgb(0 0 0 / 12%)` / `0 20px 55px rgb(0 0 0 / 55%)` |
| Header height | `--header-height` | 60px |
| Display font | `--font-display` | `"Nasalization", ui-sans-serif, system-ui, sans-serif` |
| Body font | `--font-body` | VenomFab: `"Venom Helvetica Neue", "Helvetica Neue", Helvetica, Arial, sans-serif`; built here as `Helvetica, Arial, "Segoe UI", system-ui, sans-serif` (see 1.6) |

All VenomFab colors are hex; it defines no oklch values. Our `src/shadcn.css` and `apps/timeclock/src/theme.css` oklch defaults are replaced by the mappings below, not converted.

**Naming trap:** do not copy VenomFab's `--color-*` names into our `:root`. Our `@theme inline` blocks already own `--color-border`, `--color-muted` and the rest. Add the new values under a `--venom-*` prefix (`--venom-purple`, `--venom-purple-strong`, `--venom-purple-soft`, `--venom-gold`, `--venom-bg`, `--venom-surface`, `--venom-surface-raised`, `--venom-surface-high`, `--venom-border`, `--venom-border-strong`, `--venom-focus`, `--font-display`, `--font-body`) and point existing tokens at them.

### 1.2 Mapping onto our existing tokens (`src/styles.css`, `apps/timeclock/src/style.css`)

| Our token | Light | Dark (`.dark`, `[data-theme=dark]`) |
|---|---|---|
| `--surface-page` | unchanged (`#fff`; VenomTime `#f7f7f8`) | `#0b0d10` |
| `--surface-card` | `#fff` | `#111419` |
| `--surface-metal` | `#edeeef` | `#1d222a` |
| `--text-body` | `#222` | `#f3f4f6` |
| `--text-muted` | `#6b6b6b` (VenomTime `#62666b`) | `#929aa6` |
| `--border-default` | `#c9cccf` | `#292f38` |
| `--purple-700` (fills, selected) | `#7650b7` | `#7650b7` |
| `--purple-900` (hover of a purple fill) | `#6541a5` | `color-mix(in srgb, #7650b7 80%, #111419)` (VenomFab `hover:bg-primary/80`) |
| `--purple-100` (soft selected fill) | `#efeaf6` | `rgb(118 80 183 / 15%)` |
| `--accent-text` (purple text) | `#461d7c` | `#c3aef2` |
| `--text-link` | `#461d7c` | `#c3aef2` (was gold; gold is now reserved, see 1.4) |
| `--gold-500` | `#f2c94c` | `#f2c94c` |
| `--gold-600`, `--gold-100` | unchanged | unchanged |
| `--go-*`, `--stop-*` | unchanged | dot/text `#54d494` / `#ff6f7c`; bg at 12% over the card |
| `--shadow-sm` | unchanged | `0 8px 24px rgb(0 0 0 / 12%)` |
| new `--venom-focus` | `#7650b7` | `#9b75db` |
| new `--venom-input-border` | `#8a8f96` | `#6b7686` (see risk R4) |

shadcn layer (`src/shadcn.css` override block and `apps/timeclock/src/theme.css`): `--primary: var(--venom-purple)`, `--primary-foreground: #fff`, `--secondary: var(--surface-metal)`, `--secondary-foreground: var(--text-body)`, `--accent: var(--purple-100)`, `--accent-foreground: var(--text-body)`, `--ring: var(--venom-focus)`, `--popover` dark `#171b21`, `--radius: 0.625rem`; `--radius-sm` becomes `calc(var(--radius) - 4px)` instead of the fixed 4px. `--font-heading: var(--font-display)`, `--font-sans: var(--font-body)`.

Check every current `--secondary` user before repointing it: today `--secondary` is the purple fill and `--primary` is gold, so the two swap roles. `button.tsx` `default` loses its `hover:bg-[var(--gold-600)]` and uses `hover:bg-primary/80`.

Student tokens (`--vs-*` in `src/shadcn.css`): `--vs-primary`, `--vs-primary-fill` become `#7650b7` and `--vs-on-primary` `#fff` in every block (phone light and both dark blocks are gold today); `--vs-primary-hover` `#6541a5`. Dark `--vs-page` `#0b0d10`, `--vs-card` `#111419`, `--vs-border` `#292f38`, `--vs-text`/`--vs-heading` `#f3f4f6`, `--vs-muted` `#929aa6`, `--vs-bar` `#111419`, `--vs-bar-active` `#c3aef2`. Light `--vs-bar-active` `#461d7c`. Light lavender surfaces stay as approved on October 26-27.

### 1.3 Sizes we do not copy

VenomFab controls are 32px high (`--control-height`). Ours stay at a 44px minimum touch target (`.button`, nav links, header buttons). Copy the radius (10px buttons and inputs, 12px cards, 9px nav pills, 999px chips), not the height.

### 1.4 Gold: where it is still used

1. The wordmark suffix and the hornet logo.
2. Warning status (chips, stripes, notes): `#f2c94c` on dark, `#7a5a00` text on light.
3. The existing development and review banners (`--gold-100` / `--gold-600`), unchanged.
4. The unread-count dot on the dark header (`#0b0d10` on `#f2c94c`).

Gold is no longer used for: primary buttons, selected/current nav, switch tracks, links, the initials avatar, or the **focus ring**. The focus ring becomes `outline: 3px solid var(--venom-focus); outline-offset: 2px` everywhere (today's gold ring is 1.48:1 on white and fails).

### 1.5 Contrast (AA: 4.5:1 text, 3:1 large text, UI parts and focus rings)

| Pair | Ratio | Result |
|---|---|---|
| `#fff` on `#7650b7` (primary button, both themes) | 5.83 | pass |
| `#fff` on `#6541a5` (light hover) / on dark hover mix | 7.36 / 7.52 | pass |
| `#fff` on `#8a61cc` | 4.50 | borderline: never a text background |
| `#7650b7` as text on `#fff` / `#f7f7f8` / `#efeaf6` | 5.83 / 5.45 / 4.93 | pass |
| `#7650b7` as text on `#0b0d10` / `#111419` | 3.34 / 3.16 | **fail for text**: use `#c3aef2` |
| `#c3aef2` on `#0b0d10` / `#111419` / soft-purple pill | 9.87 / 9.37 / 8.32 | pass |
| `#461d7c` on `#fff` / `#efeaf6` | 12.16 / 10.29 | pass |
| `#f3f4f6` on `#0b0d10` / `#111419` / soft-purple pill | 17.68 / 16.77 / 14.89 | pass |
| `#929aa6` on `#0b0d10` / `#111419` / `#171b21` / `#1d222a` | 6.85 / 6.50 / 6.09 / 5.63 | pass |
| Gold `#f2c94c` on `#0b0d10` / `#111419` | 12.26 / 11.63 | pass |
| Gold `#f2c94c` on `#fff` | 1.59 | **fail**: gold text never sits on a light surface |
| `#8a6500` on `#fff` (wordmark suffix on light, see R2) | 5.33 | pass |
| Focus `#7650b7` on `#fff`; `#9b75db` on `#0b0d10` / `#111419` | 5.83; 5.52 / 5.24 | pass (3:1 needed) |
| Dark chips, text on own 12% tint: success / gold / danger / info `#7aa7ff` | 7.92 / 9.08 / 5.84 / 6.36 | pass |
| Light chips, text on 12% tint: `#216327` / `#9b211b` / `#7a5a00` / `#1f4fa8` / `#461d7c` | 6.20 / 6.56 / 5.94 / 6.69 / 10.29 | pass |
| `#6b6b6b` on `#efeaf6` | 4.51 | borderline: use `--text-body` inside a selected pill |
| Borders `#292f38` on `#0b0d10`; `#343b46` on `#171b21` | 1.44; 1.53 | decorative only (R4) |

### 1.6 Fonts and loading

- Nasalization: `public/assets/fonts/Nasalization.ttf` already exists and has the same SHA-256 prefix (`9e2496ff…`) as VenomFab's managed copy. One weight only; set headings to `font-weight: 400`. VenomFab sets nav links to 700, which the browser synthesizes; copy that for nav tabs only.
- Declare once in `src/styles.css`: `@font-face{font-family:"Nasalization";src:url("/assets/fonts/Nasalization.ttf") format("truetype");font-display:swap}`. Remove the Canaith `@font-face`, `Canaith.ttf` and `import '@fontsource/anton/latin-400.css'` in `src/main.tsx`. Leave `package.json` and the lockfile to the integration owner.
- `index.html` (both apps): `<link rel="preload" href="/assets/fonts/Nasalization.ttf" as="font" type="font/ttf" crossorigin>`. CSP is already `font-src 'self'`.
- Port VenomFab's `prepareTypography()` as `src/lib/prepare-typography.ts`: `await Promise.race([document.fonts.load('16px "Nasalization"'), 1500 ms timer])` inside try/catch, then render. A slow or failed font must never block the app; after 1.5 s it renders in the fallback. Await it before `createRoot(...).render` in `src/main.tsx` and `apps/timeclock/src/main.tsx`.
- Service worker: add the font path to `PRECACHE` in `public/sw.js` and bump `VERSION`. `public/offline.html` gets the same `@font-face` in its inline style and drops Anton.
- VenomTime serves its own `public/`: copy the file to `apps/timeclock/public/assets/fonts/Nasalization.ttf`.
- Body font: VenomFab bundles 11 Helvetica Neue files. Do not copy them (license not established, R5). Built as `--font-body: Helvetica, Arial, "Segoe UI", system-ui, sans-serif` (also in `public/offline.html`). "Helvetica Neue" was dropped after it rendered wide on a team Windows machine.

## 2. Headers

The top bar is dark in **both** themes (it is `#222` today), so the gold suffix always has contrast. Give the bar a class that re-declares the dark values locally (`--venom-focus: #9b75db`, text `#f3f4f6`, muted `#929aa6`).

### 2.1 Shared bar

- `position: sticky; top: 0`; `min-height: 60px` (56px below 1024px) plus `env(safe-area-inset-top)`; `background: color-mix(in srgb, #0b0d10 88%, transparent)`; `backdrop-filter: blur(18px)`; `border-bottom: 1px solid #292f38`; no shadow, no thick purple rule.
- Layout: `grid-template-columns: minmax(210px, auto) 1fr auto; gap: 20px; padding-inline: max(24px, env(safe-area-inset-left))`. Below 1024px: `1fr auto`, padding 13px.
- Brand link: hornet `logo-mark-white-text.png` at 34×34 (`object-fit: contain`; 31px at ≤520px), gap 10px, then the wordmark: `font: 400 1.5rem/1 var(--font-display); letter-spacing: .02em; white-space: nowrap` (1.125rem at ≤520px). Markup: `<span>Venom<span class="brandAccent">Status</span></span>`, accent `color: var(--venom-gold)`, "Venom" `#f3f4f6`. Mixed case, no `text-transform`. The link keeps an accessible name of "Venom Status" (with a space).
- Nav tabs (desktop): centered, gap 4px. Each link `min-height: 44px; padding: 0 13px; border-radius: 9px; font: 700 15px var(--font-display); color: #929aa6`. Hover, keyboard focus and current (`aria-current=page`): `color: #f3f4f6; background: rgb(118 80 183 / 15%)`. Focus also shows the ring. No underline, no gold.
- Avatar: 36px circle at the right, inside a 44px button. Fill `#1d222a`, 1px `#292f38` border, initials in body font 600 13px `#f3f4f6`. Not gold, not Nasalization.

### 2.2 Venom Status, Coach / Travel Lead / Mentor / Parent (`src/AppShell.tsx`, `features/design-review/ReadinessReview.module.css`)

- Row 1 = the shared bar. The group nav (`.groupNav`) moves into its center column on ≥1024px. Right side: Inbox bell, Switch role, avatar.
- The avatar opens a menu built from the existing `components/ui/dropdown-menu.tsx`: name, "{Role} · {email}", season name, Dark mode switch, Sign out. This replaces the inline name block, theme button and Sign out button. Labels and behavior are unchanged; only their place moves. If that proves larger than a styling change, keep the inline controls and restyle them (see R6).
- The line "8044 Denham Venom" (Canaith) and "VENOM STATUS · {season}" is replaced by the wordmark; the season name moves into the avatar menu.
- Row 2 (`.subNav`) stays, themed with the page: links in body font 600 14px, radius 9px, 44px high; current = `background: var(--purple-100); color: var(--accent-text); border-color: var(--venom-purple)`. Not a solid purple fill.
- Phone (<1024px): bar shows hornet, wordmark, bell, avatar. The bottom bar and More sheet stay as built (we do not adopt VenomFab's hamburger sheet). Bottom bar: `background: var(--surface-card)`, 1px top border, labels body font 12px 700; current item `color: var(--accent-text)` with a 3px `var(--venom-purple)` top indicator.
- Sticky offsets (`.event-workspace-nav{top:162px}`, `[id^="event-"]{scroll-margin-top}`, `--app-header-height`) depend on header height: re-measure after the change.

### 2.3 Venom Status, Student (`src/components/student-shell/`)

- Phone header: same bar at 56px replaces the purple gradient (`--vs-header` becomes `#0b0d10` with the 1px border). Hornet 26px, wordmark 1.125rem replaces the uppercase "VENOM STATUS" words, bell, avatar (neutral, as 2.1).
- Desktop sidebar (220px) stays a sidebar: `background: #0b0d10`, 1px right border `#292f38`; brand block = hornet + wordmark 1.25rem on one line. `.sideLink[aria-current=page]`: soft-purple pill, text `#f3f4f6`, no gold border. `.sideCount` and `.bellCount` stay gold on dark.
- Switch tracks (`[aria-checked=true] > .track`): `var(--venom-purple)` with a white knob.
- Bottom bar: as 2.2, using `--vs-bar-active`.
- `.sidebarWords`, `.headerWords`, `.avatar`, `.sheetTitle`, `.main h1,h2,h3` lose Anton (section 3).

### 2.4 VenomTime (`apps/timeclock/src/main.tsx`, `style.css`)

- `.tc-header` becomes the shared bar: hornet 34px + `Venom` + gold `Time`. No nav tabs and no avatar (shared device).
- The wordmark is the page `<h1>` here. The eyebrow "FIRST TEAM 8044 · DEVELOPMENT" moves to the right side as small muted body text (12px 700 uppercase, `#929aa6`).
- Remove `border-bottom: 4px solid var(--purple-700)`; use the 1px border. The dark-mode switch stays where it is; its checked track becomes purple.

## 3. Typography

Nasalization is far wider than Anton, so every size drops.

| Element | Size / line height | Notes |
|---|---|---|
| Page title `h1` | `clamp(1.55rem, 3vw, 2rem)` / 1.15 | weight 400, `letter-spacing: .02em`, `text-wrap: balance` |
| Section `h2` | 1.25rem / 1.2 | |
| Card or panel title `h3`, dialog/sheet titles | 1rem / 1.3 | |
| `h4`, eyebrows, labels | body font, 600-700 | unchanged |
| Nav tabs | 15px, weight 700 | header only |
| Big count on a tile (days, hours, percent) | max 28px | was 34px Anton |

Global rule in `src/styles.css` and `apps/timeclock/src/style.css`: `h1,h2,h3{font-family:var(--font-display);font-weight:400;letter-spacing:.02em}`, plus the shadcn title slots VenomFab lists (`[data-slot="card-title"]`, `dialog-title`, `sheet-title`, `tabs-trigger`).

Nasalization must **not** be used for:

- Body text, descriptions, help text, error messages, legal pages.
- Tables: headers and cells (`th` stays body font 12px 700 uppercase).
- Money, anywhere. Amounts use the body font with `font-variant-numeric: tabular-nums` (`.money-stat strong`, `.metric-value` when it shows dollars, finance tables).
- Buttons, inputs, selects, labels, chips and badges, the initials avatar (VenomFab keeps all of these in the body font).
- Uppercase letter-spaced labels (`.eyebrow`, `.metric-label`, `.season`).
- Anything under 13px, and any heading that is a full sentence or regularly exceeds about 40 characters (use body font 700).
- PDF output (`src/lib/field-trip-pdf.ts`) and emails: untouched.

## 4. Cards, chips and stripes

**Cards** (`.card` in `src/styles.css`, `[data-slot=card]`, module panels such as `.panel` / `.eventSummary` / `.studentsPanel`, `.tc-panel` / `.tc-card`): `border: 1px solid var(--border-default); border-radius: 12px; background: var(--surface-card); box-shadow: var(--shadow-sm)`. In dark that is a `#111419` card on a `#0b0d10` page with a `#292f38` border.

**Left stripe** = `border-left: 4px solid <color>` replacing the left border; the card keeps its radius.

- Purple (`--venom-purple`): summary and stat tiles and dashboard entry cards only (`.summary-grid .card`, `.metric-grid .card`, report stat cards in `DashboardReports.module.css`, VenomTime event cards).
- Status color: a card whose whole content has one status (a to-do card that is overdue, a withdrawal waiting for review). Use the chip colors below.
- Notes: the existing `.note` / `.locked` (3px gold) become 4px in the warning color.
- Never: every card in a list by default, nested cards, table rows, dialogs, sheets, forms, Student Home tiles (except an urgent `ActionCard`). One stripe per card. A stripe never carries meaning alone; the card also has a chip or text.

**Chips** (`.badge*` in `src/styles.css`, `components/ui/badge.tsx`, `components/dashboard/StatusBadge.tsx`, `.ready/.open/.na` in modules): pill `border-radius: 999px; border: 1px solid; padding: 1px 8px; min-height: 22px; font: 700 12px var(--font-body)`. Border = status color at 45-50% alpha, fill = status color at 12% alpha, text = status color.

| Our class / tone | Dark text | Light text |
|---|---|---|
| `.badge-ready`, `success` | `#54d494` | `#216327` |
| `.badge-open`, `urgent` | `#ff6f7c` | `#9b211b` |
| `.badge-todo`, `warning` | `#f2c94c` | `#7a5a00` |
| info (new, if needed) | `#7aa7ff` | `#1f4fa8` |
| `.badge-done`, `calm`, selected | `#c3aef2` on soft purple | `#461d7c` on `#efeaf6` |
| `.badge-pending`, `.na` | `#929aa6`, border `#292f38`, no fill | `#6b6b6b`, border `#c9cccf`, no fill |

`.badge-done` stops being a solid purple fill. `urgentStrong` (solid red, white text) stays for Student Home. `.filter-chip.active`, `.wizard-steps button.active`, `[aria-pressed=true]` and `.selectedEvent` all become the soft selected style (`--purple-100` fill, `--venom-purple` border, `--accent-text` text) except the wizard's current step, which keeps a solid `--purple-700` fill with white text.

## 5. VenomTime rename

Change (what people see):

- `apps/timeclock/index.html`: `<title>VenomTime · Denham Venom</title>`; add `theme-color` `#0b0d10`, a favicon link and the font preload.
- `apps/timeclock/src/main.tsx`: header `<h1>` (wordmark), footer "Denham Venom · VenomTime", and the sentences at lines 134, 339 and 364 ("Timeclock is available only to…", "…sign out of Timeclock.", "Timeclock is unavailable…").
- **Built differently (owner decision, November 30):** VenomTime gets `apps/timeclock/public/manifest.webmanifest` (name and short name "VenomTime", `theme_color` and `background_color` both `#0b0d10`, matching `index.html`), icons, and the title "VenomTime". Venom Status installs as "VenomStatus". There is still no service worker in `apps/timeclock`.
- Venom Status copy that names the other app to people: `src/copy/mentor-home-copy.ts`, `src/features/attendance-report/copy.ts`, `src/lib/operations-copy.ts`, `src/lib/report-copy.ts`, `src/PublicPages.tsx`, `src/features/operations/AttendanceOperations.tsx`. Review each hit of `rg -n Timeclock src --glob '!*.test.ts'` on its screen; do not find-and-replace.
- Docs: `AGENTS.md` overview and Timeclock section, `README.md`, `docs/LANGUAGE.md` (add: the Timeclock app is shown as "VenomTime"; update the Student shell row from "VENOM STATUS" to the wordmark), a dated entry in `docs/DECISIONS.md`, `HANDOFF.md`.

Keep (infrastructure and history): folder `apps/timeclock`, package `@denham-venom/timeclock`, Worker `denham-venom-timeclock`, scripts `dev:timeclock` / `check:timeclock` / `cloudflare:timeclock`, `convex/timeclock*.ts` and all function and table names, the auth `storageNamespace` `timeclock:${convexUrl}` (changing it signs every device out), CSS prefix `tc-`, the domain, `docs/TIMECLOCK_*.md` file names, `docs/releases/`.

Deferred (needs a backend sync, so the integration owner decides): strings returned from `convex/` that say "Timeclock" (errors, the Event spreadsheet note "more than one Timeclock session" in `convex/sheetKinds/event.ts` and its row in `LANGUAGE.md`).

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

## 7. Open risks and questions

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
