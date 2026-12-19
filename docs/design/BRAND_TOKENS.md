# Brand alignment: tokens, mapping, contrast and fonts

Section 1 of [BRAND_ALIGNMENT.md](BRAND_ALIGNMENT.md) (status, owner decisions and open risks live there). Section numbers 1.1 to 1.6 are cited from code comments and are unchanged.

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
