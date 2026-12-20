# Brand alignment: headers, typography, cards and chips

Sections 2 to 4 of [BRAND_ALIGNMENT.md](BRAND_ALIGNMENT.md) (status, owner decisions and open risks live there). Section numbers 2.1 to 2.4, 3 and 4 are cited from code comments and are unchanged.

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
