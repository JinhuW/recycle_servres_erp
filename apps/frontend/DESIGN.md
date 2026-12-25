---
name: Recycle Servers ERP
description: Dense internal tool for a used-server business. Near-white, bordered, one teal-green accent.
source: apps/frontend/src/styles/tokens.css (:root). If this file and tokens.css disagree, tokens.css wins; fix this file.
colors:
  --bg: oklch(0.99 0.003 100)
  --bg-soft: oklch(0.975 0.004 100)
  --bg-elev: "#ffffff"
  --border: oklch(0.92 0.005 240)
  --border-strong: oklch(0.86 0.006 240)
  --fg: oklch(0.22 0.012 250)
  --fg-muted: oklch(0.48 0.012 250)
  --fg-subtle: oklch(0.62 0.012 250)
  --fg-on-inverse: "#ffffff"
  --accent: oklch(0.62 0.13 165)
  --accent-soft: oklch(0.95 0.04 165)
  --accent-strong: oklch(0.52 0.14 165)
  --accent-fg: "#ffffff"
  --pos: oklch(0.62 0.13 165)
  --pos-soft: oklch(0.96 0.035 165)
  --pos-strong: var(--accent-strong)
  --neg: oklch(0.62 0.16 22)
  --neg-soft: oklch(0.96 0.04 22)
  --neg-strong: oklch(0.50 0.16 22)
  --warn: oklch(0.78 0.13 75)
  --warn-soft: oklch(0.97 0.05 85)
  --warn-strong: oklch(0.45 0.13 75)
  --warn-loud: oklch(0.57 0.15 70)
  --warn-loud-fg: white
  --info: oklch(0.62 0.13 250)
  --info-soft: oklch(0.96 0.035 250)
  --info-strong: oklch(0.45 0.13 250)
  --cool: oklch(0.62 0.13 295)
  --cool-soft: oklch(0.96 0.04 295)
  --cool-strong: oklch(0.45 0.16 295)
  --chart-out: oklch(0.55 0.02 250)
typography:
  --font-sans: "'Inter', system-ui, sans-serif"
  --font-mono: "'JetBrains Mono', ui-monospace, monospace"
  --text-2xs: 11px
  --text-xs: 12px
  --text-sm: 13px
  --text-md: 14px
  --text-lg: 16px
  --text-xl: 20px
  --text-2xl: 28px
  --leading-tight: 1.25
  --leading: 1.45
  --weight-regular: 400
  --weight-medium: 500
  --weight-semibold: 600
  --tracking-caps: 0.04em
  --tracking-tight: -0.015em
spacing:
  --space-1: 4px
  --space-2: 8px
  --space-3: 12px
  --space-4: 16px
  --space-5: 20px
  --space-6: 24px
  --space-8: 32px
  --space-12: 48px
radius:
  --radius-xs: 4px
  --radius-sm: 6px
  --radius-md: 8px
  --radius-lg: 12px
  --radius-xl: 16px
  --radius-pill: 999px
  --radius: var(--radius-lg)
elevation:
  --shadow-xs: active segment
  --shadow-sm: card lifting on hover
  --shadow-md: popovers, menus, toasts
  --shadow-lg: modals, drawers, .sel-bar
  --shadow-sheet: bottom sheets (upward)
  --focus-ring: 0 0 0 2px var(--bg-elev), 0 0 0 4px var(--accent)
  --focus-ring-field: 0 0 0 3px var(--accent-soft)
motion:
  --ease: cubic-bezier(0.2, 0, 0, 1)
  --dur-fast: 120ms
  --dur: 180ms
density:  # default = comfortable; [data-density="compact"] in desktop.css
  --pad-y: 14px / compact 9px
  --pad-x: 16px / compact 12px
  --row-h: 48px / compact 36px
  --gap: 16px / compact 10px
  --font-base: 14px / compact 13px
---

# DESIGN.md — ERP frontend

`AGENTS.md` says how to build; this file says how it looks. Read both before
writing UI. Every value below is a CSS variable from `src/styles/tokens.css`;
write the variable, never the number.

## 1. Overview

The ERP is a work tool for a handful of people who sit in it all day:
purchasing, inventory, sell orders, payments, lead monitors. It is read far
more than it is admired, so the design is **refine, not restyle**:

- Near-white surfaces, 1px borders for structure, almost no shadow.
- One brand colour: the teal-green "profit" accent. Everything else is grey
  or a status tone that carries meaning.
- Dense, calm tables. Numbers line up; ids are monospace.
- One hierarchy everywhere: page title → card title → body → meta.
- Two shells from one bundle: the desktop shell (`.app`, sidebar + `.main`)
  and the phone PWA shell (`.phone-app`, `.ph-*` classes). Tokens are shared;
  components are not.
- Light theme only. There is no dark theme; don't add `prefers-color-scheme`
  branches.

## 2. Colors

### Brand & accent
- `--accent` is the only brand hue. It means "money in / profit / done / the
  thing you're on": active nav icon, active tab underline, focus border,
  checked toggle, positive money.
- `--accent-strong` for accent **text** and hover ink; `--accent` is a fill.
- `--accent-soft` for selected-row fill (`.table tr.row-selected`), a focused
  field's halo, AI-filled inputs. Never the keyboard focus ring: on white it
  is about 1.1:1.
- No second brand colour. A new feature does not get its own hue.

### Surface
| Token | Use |
| --- | --- |
| `--bg` | page canvas |
| `--bg-soft` | table header row, row hover, `.modal-foot`, `.seg` track, muted chip |
| `--bg-elev` | cards, inputs, modals, popovers (anything sitting "on" the canvas) |
| `--border` | default 1px rule: cards, table rows, dividers |
| `--border-strong` | control outlines (`.btn`, `.input`), pressed status chip |

### Text
| Token | Use |
| --- | --- |
| `--fg` | body, values, titles |
| `--fg-muted` | secondary labels, inactive controls, icons beside text |
| `--fg-subtle` | meta: timestamps, help text, table headers, `.page-sub` |
| `--fg-on-inverse` | ink on near-black fills (`.btn.primary`, `.toast`, `.sel-bar`) |

`--fg-subtle` is the floor. Nothing that must be read goes lighter.

### Semantic (status tones)
Each tone has a **fill** (`--X`), a **soft** background (`--X-soft`) and a
**strong** ink (`--X-strong`). Text on a soft fill uses the strong ink.

| Tone | Meaning | Examples |
| --- | --- | --- |
| `pos` | money in, profit, completed, in stock | paid, sold, margin > 0 |
| `neg` | money out of plan, loss, failed, destructive | overdue, loss, delete |
| `warn` | needs a human: pending, due, stale, missing | awaiting payment, stale price, blank required field |
| `info` | in progress, neutral system state | shipped, in transit, draft synced |
| `cool` | fourth category tone (HDD); never a status | category chips only |
| `muted` | inactive, archived, n/a | closed, archived, unknown |

Rules:
- **Amber text uses `--warn-strong`, never `--warn`.** `--warn` lands ~2:1 on
  our surfaces; it is a fill and dot colour only.
- `--warn-loud` is reserved for `.toast.warn` (the one amber that carries
  white text, 4.6:1). Don't use it elsewhere.
- Info ink is `--info-strong`, cool ink is `--cool-strong`; don't re-type
  their oklch values.
- `--chart-out` is the de-emphasis series in charts (money out). A chart uses
  at most the accent, one info/series hue and `--chart-out`.
- Colour never carries meaning alone: pair a tone with a label or icon.
- Leaderboard medals (`.lb-rank.gold/silver/bronze`) are the only sanctioned
  off-token colours.

## 3. Typography

### Font family
- `--font-sans` (Inter, self-hosted) for everything.
- `--font-mono` (JetBrains Mono) via `.mono` for identifiers: serials, part
  numbers, order/PO ids, tracking numbers, SKUs, hashes, and money columns
  that must align across rows. Not for prose or labels.
- Body uses `font-feature-settings: 'cv11', 'ss01', 'ss03'`; don't override.

### Hierarchy
The scale is the whole vocabulary. **A font-size not in the scale is a bug**
(no 11.5px, 12.5px, 13.5px, 22px, 26px).

| Step | Size | Weight | Use |
| --- | --- | --- | --- |
| `--text-2xs` | 11 | medium, uppercase, `--tracking-caps` | eyebrows, `.table th`, rail labels |
| `--text-xs` | 12 | regular/medium | chips, meta, help text, `.card-sub`, `.kpi-label`, `.btn.sm` |
| `--text-sm` | 13 | regular/medium | table cells, buttons, inputs, tabs, nav, `.card-title` (semibold) |
| `--text-md` | 14 | regular | body copy at default density (`--font-base`) |
| `--text-lg` | 16 | semibold | `.modal-title`, phone section titles |
| `--text-xl` | 20 | semibold, `--tracking-tight` | `.page-title`, phone `.ph-header h1` |
| `--text-2xl` | 28 | semibold, `--tracking-tight`, tabular | `.kpi-value`, hero figures only |

### Principles
- **2xs is for uppercase eyebrows, table header cells, and the sub-label
  under a name in fixed-width chrome** (sidebar brand, avatar role, settings
  nav). Body copy never drops below `--text-xs`.
- Three weights: `--weight-regular`, `--weight-medium`, `--weight-semibold`.
  No 650, 550, 700. Bold is not emphasis in a table; colour or position is.
- Line height: `--leading` for text, `--leading-tight` for headings and
  single-line controls.
- `--tracking-tight` only at `--text-xl` and up; `--tracking-caps` only on
  uppercase.
- **Numbers that compare (tables, KPIs, totals) use tabular figures**
  (`.tabular`, `.num`, or `.mono`).

## 4. Layout

### Spacing
- 4px grid: `--space-1` … `--space-12`. **A margin, padding or gap off the
  grid is a bug** (no 6, 7, 9, 10, 14, 18, 22px in new code).
- Inside a control: `--space-1`/`--space-2`. Between controls: `--space-2`.
  Card padding and page section gap: `--space-4`/`--space-5`. Page gutter:
  `--space-6`. Empty-state breathing room: `--space-12`.
- Density-sensitive spacing (table cell padding, card body, page gap) reads
  `--pad-y`, `--pad-x`, `--gap`, not a fixed space token.

### Grid
- Desktop shell: `.app` grid = sidebar + `.main` (`minmax(0, 1fr)` so wide
  tables can't push past the viewport). Only `.main` scrolls.
- Every desktop view renders inside `.page` (flex column, uniform section
  gap). Head is `.page-head` → `.page-title` / `.page-sub` / `.page-actions`.
- Helpers: `.row`, `.col`, `.grid-2`, `.grid-3`, `.kpi-grid` (4-up; 2-up below
  900px). They all gap with `--gap`.
- Phone shell: `.phone-app` → `PhHeader` (`.ph-header`) → `.ph-scroll` →
  `PhTabBar` (`.ph-tabbar`). Under 720px at load you are in the phone shell;
  don't build responsive desktop pages for phone widths.

### Density
- `[data-density="compact" | "comfortable"]` on the root swaps `--pad-y`,
  `--pad-x`, `--row-h`, `--gap`, `--font-base`. It's a user preference
  (`lib/preferences.tsx`).
- New dense surfaces read these vars so they follow the setting for free.
  Don't add new `[data-density=…] .my-thing` overrides when a var would do.

## 5. Elevation & depth

Borders carry structure; shadows only say "this floats".

| Layer | Treatment |
| --- | --- |
| page, cards, KPIs, tables | 1px `--border`, **no shadow at rest** |
| hover-lift card (clickable tile) | `--shadow-sm` on hover only |
| active segment in `.seg` | `--shadow-xs` |
| popover, menu, toast, combobox list | `--shadow-md` |
| modal, drawer, `.sel-bar` | `--shadow-lg` |
| phone bottom sheet (`PhSheet`, PWA intro) | `--shadow-sheet`, cast upward |

- No shadow on inline elements, inputs, buttons or chips.
- Backdrop: `.modal-backdrop` dims the page; don't stack a second dimmer.
- z-index ladder: sticky table bits 1–3, `.save-bar` 5, popover backdrop 40,
  `.sel-bar` 80, modal/toast 100, nested dialog 110/120 via `Modal zIndex`.
  Don't invent values in between.

## 6. Shapes

| Token | Use |
| --- | --- |
| `--radius-xs` 4 | tags/tokens inside a control (`.sn-token`), small badges |
| `--radius-sm` 6 | `.seg` inner buttons, `.btn.sm`, `.pill` |
| `--radius-md` 8 | `.btn`, `.input`, `.select`, `.textarea`, `.seg` track |
| `--radius-lg` 12 | `.card`, `.kpi`, `.popmenu`, toasts (`--radius` is this) |
| `--radius-xl` 16 | `.modal-shell`, drawers, `PhSheet`, `.sel-bar` |
| `--radius-pill` | `.chip`, `.status-chip`, `.wh-pill`, avatars, toggles |

A nested element's radius is never larger than its container's.

## 7. Components

Use the existing class or component. If it doesn't fit, extend it in the
shared stylesheet; don't fork a page-local look-alike.

### Buttons — `.btn`
- Base `.btn`: `--bg-elev`, `--border-strong` outline, `--text-sm` medium,
  `--radius-md`. Sizes by min-height: `.sm` 26px, default 32px, `.lg` 40px;
  icon variants `.icon`, `.icon-only` (+`.sm`, 28px). `.btn.icon.sm` has no
  min-height: it sits inside a chip or a line of text and takes the glyph's
  size.
- `tokens.css` loads after `desktop.css`, so a page class that changes a
  button's size, padding or colour is written paired, `.btn.my-thing`, or it
  loses to `.btn` on source order. The variant hovers (`.btn.primary`,
  `.accent`, `.ghost`) are wrapped in `:where()` so they weigh no more than the
  variant itself, and a page's own hover (`.sel-bar .btn.ghost:hover`) wins.
- **One primary per view region** (page head, card head, modal foot, save
  bar): `.btn.primary`, near-black `--fg` with `--fg-on-inverse` ink.
- **`.btn.accent` is reserved for money-positive commits**: record payment,
  mark paid, confirm sale. Not for "Save" or "Next".
- `.btn.ghost` for tertiary/toolbar actions and inside `.sel-bar`.
- Destructive actions are `.btn.danger` (`<Button variant="danger">`): the
  default outline with `--neg-strong` ink, a red wash on hover, usually inside
  a confirmation dialog; there is no red filled button.
- New buttons use `components/Button.tsx` (`variant` primary / secondary /
  danger / accent / ghost, `size` sm / md / lg); a link styled as a button
  takes `buttonClass()`. There is no `btn-primary`, `btn-sm` or `btn-ghost`.
- Order in a footer: secondary left of primary, primary rightmost.
- Split actions: `.popmenu-wrap` + `.popmenu` / `.popmenu-item`; the caret
  rotates via `[aria-expanded]`.
- `:disabled` = 0.5 opacity; always explain why nearby (help text or title).

### Cards — `.card`
- `.card` → `.card-head` (`.card-title`, `.card-sub`, actions right) →
  `.card-body` or a bare `.table-scroll`.
- 1px `--border`, `--radius-lg`, no shadow. Don't nest cards; use a
  `.divider` or a sub-heading.
- Status filters under a head: `.card-head.has-rail` + `.status-rail` of
  `.status-chip` (`[aria-pressed]`, `.sc-dot`, `.sc-n`); facets in
  `.facet-rail`.

### KPIs — `.kpi`
`.kpi-label` (xs, subtle) → `.kpi-value` (2xl, semibold, tabular) →
`.kpi-trend.up|.down` (pos/neg). Four per `.kpi-grid`. No sparkline colours
beyond the chart rule in §2.

### Inputs & forms
- `.field` wraps `.label` (+ `.req` asterisk) → control → `.help` /
  `.field-hint`. Rows of fields: `.field-row`.
- Controls: `.input`, `.select` (custom chevron), `.textarea`, `.input.mono`
  for identifiers. Typeahead: `components/Combobox.tsx`. Toggles: `.toggle`
  (+ `.toggle-row`). Segmented choice: `.seg`.
- **Focus.** A field (`.input`, `.select`, `.textarea`, a search box) on
  `:focus` gets an `--accent` border plus `--focus-ring-field`. Every other
  focusable element gets `:focus-visible` with `--focus-ring`: a 2px
  surface-coloured gap, then a 2px `--accent` band (3.4:1 on white, so it
  passes WCAG 1.4.11 on any surface and around a filled button). Write the
  focus rule after any variant rule that resets `border-color` or
  `box-shadow`. Don't remove outlines without replacing them.
- AI-prefilled: `.ai-filled`; low confidence: `.ai-low-conf`. Required and
  blank: `.field.is-missing` (warn-strong label).
- Edit pages with a dirty draft use the sticky `.save-bar` (`.save-bar-msg`,
  `.save-bar-actions`).

### Navigation
- Desktop: `Sidebar.tsx` (`.nav-item`, `.active` gets accent icon,
  `.badge`, `.badge.due` in warn tones). Folds to a 64px icon rail
  (`.sidebar-folded`, forced under 900px); links keep an `aria-label`.
- `Topbar.tsx` (`.topbar`) carries workspace context only, not page actions.
- In-page sections: `.tabs` / `.tab.active` (2px accent underline).
- Phone: `PhTabBar` bottom bar; `PhHeader` per screen.

### Tables — `.table`
The ERP's main surface; keep them calm.
- Wrap wide tables in `.table-scroll`; the actions column is `.col-actions`
  (sticky right) and the first column pins left once the table scrolls, with
  a soft edge on each side where content is hidden. Put the row's name in the
  first column. Long in-card tables cap height (`.lb-scroll`) with a
  sticky header.
- `th`: `--text-2xs`, uppercase, `--tracking-caps`, `--fg-muted`, on
  `--bg-soft`. Sortable headers use `SortTh`.
- `td`: `--text-sm`, padding from `--pad-y`/`--pad-x`, 1px `--border` row
  rule. No zebra stripes, no vertical rules.
- **Numbers: `.num` — right-aligned, tabular-nums.** Header of a numeric
  column is right-aligned too.
- **Ids, serials, part numbers: `.mono`.** Long serial lists: `SerialNumbers`
  / `.sn-list` with a `+N` `.sn-more` chip, not a wrapped wall.
- Money sign colour: `.pos` / `.neg` on the value cell only, never the row.
- Hover: `tr.row-hover`. Selection: `tr.row-selected` (`--accent-soft`) and
  the floating `.sel-bar` for bulk actions.
- Empty cell: `—` in `.muted`, not blank and not "N/A".
- Empty list: `components/EmptyState.tsx` (icon, title, why, one action), not
  a page-local `.xx-empty` class.
- A date in a cell carries `.nowrap`: CJK text breaks between any two
  characters, so "12月20日" splits in a narrow column.
- Loading: `TableSkeleton` from `components/Skeleton.tsx`, never a spinner
  over an empty table.
- One status chip per row is plenty; extra facts go in muted text.

### Chips — `.chip`
- Pill, `--text-xs`, medium. Tones: `.pos`, `.neg`, `.warn`, `.info`,
  `.cool`, `.muted`, `.accent`; `.dot` adds a leading dot. Mapping in §2.
- Clickable chip: `.chip-link`. Record links inline in text: `.rec-link`.
- `.pill` (6px radius) is legacy; new code uses `.chip`.
- Filter pills with counts: `.wh-pill` / `.status-chip`; active = inverse
  (`--fg` fill) or pressed (`--bg-soft` + `--border-strong`).

### Modals & drawers
- Desktop dialogs: **`components/Modal.tsx`** only (focus trap, Escape stack,
  backdrop-press guard). Inside: `.modal-head` (`.modal-title`,
  `.modal-sub`) → `.modal-body` → `.modal-foot` (`--bg-soft`, actions right).
- Width via `shellClassName`; `shellStyle` only for a data-driven size.
- Nested dialogs are siblings of the `<Modal>`, raised with `zIndex`.
- Errors are a blocking dialog (`showErrorDialog` / `ErrorDialog`), never a
  toast. Confirmations for destructive or money actions are dialogs.
- Phone: bottom sheets via `PhSheet`, not `Modal`.

### Toasts
- Through `lib/errorToast.ts`: `showSuccessToast` (accent) and
  `showWarnToast` (`.toast.warn`, `--warn-loud`). No error toasts.
- Near-black `.toast`, `--radius-lg`, `--shadow-md`, bottom-centre; one short
  sentence, no buttons beyond undo.

### Signature components
- **Floating selection bar** `.sel-bar`: near-black, bottom-centre, count in
  an accent `.sel-bar-pill`, ghost actions. The bulk-action pattern for any
  table with checkboxes.
- **Cost tape** (`CostTape.tsx`) and the PO commit bar: the money summary of
  a purchase; values `.mono` + tabular.
- **AI dropzone / capture** (`.ai-dropzone`, `.ai-banner`, `.ph-ai-capture`):
  the only place an animated accent glow is allowed.
- **Stepper** `.stepper` for order lifecycles: done = accent, active =
  near-black, upcoming = subtle.
- **Status rail** (see Cards): the standard list filter; reuse it rather than
  a row of buttons.

## 8. Motion
- Hover/press/colour changes: `--dur-fast` with `--ease`. Enter/exit of
  layers (modal, popover, toast, sheet): `--dur` with `--ease`.
- Nothing longer than `--dur` except skeleton shimmer and the AI pulse.
- Animate `opacity` and `transform` only. Every animation has a
  `prefers-reduced-motion: reduce` off-switch.

## 9. Writing new UI
- **Classes over inline `style={{}}`.** Add a class to the right stylesheet
  (shared primitive → `tokens.css`, desktop shell → `desktop.css`, phone →
  `phone.css`, feature → its own file) and name it after what it is.
- **Inline style only for truly dynamic values**: a width from data, a
  colour from data, a computed position. Layout, spacing and type are never
  inline.
- When inline is unavoidable, use `var(--token)`, not literals:
  `style={{ width: \`${pct}%\`, background: 'var(--accent)' }}`.
- In CSS, every colour, size, space, radius, shadow and duration is a
  `var(--…)`. A literal hex/rgba/px in new CSS needs a comment saying why
  (e.g. a fixed icon box, a hairline).
- Fallbacks like `var(--neg, #dc2626)` are not needed; the tokens always
  load.
- Translatable strings go through `useT()` (`lib/i18n.tsx`), including
  `title`, `aria-label` and placeholder text. Both `en` and `zh` must fit;
  don't size a control to the English word.
- Icons: `components/Icon.tsx`, 16px in text, 18px in the rail; colour
  inherits (`currentColor`).
- Check both densities and, for shared components, both shells.

## 10. Do's and don'ts

**Do**
- Reach for an existing class/component first; extend it shared.
- Use `--fg-muted`/`--fg-subtle` and position for hierarchy before weight or
  colour.
- Right-align and tabularise every comparable number.
- Keep one primary action per region and make it the rightmost.
- Pair every status colour with a word.

**Don't**
- Add a font size, spacing value, radius or shadow that isn't a token.
  `tests/designLint.test.ts` fails a file that gains a literal font size or a
  `var(--token, #hex)` fallback.
- Put a shadow on a card at rest, or a border plus a shadow on a popover's
  children.
- Use `--warn` for text, or `--accent` for anything that isn't
  profit/active/focus.
- Use `.btn.accent` for Save/Next, or two `.btn.primary` side by side.
- Show an error as a toast, or build a dialog without `Modal.tsx`.
- Bold whole table rows, stripe rows, or colour a full row by status.
- Ship raw English in JSX.

## 11. Migration status

The codebase predates this file: roughly 2.8k inline `style={{}}` blocks and
many stray px values (11.5px, 12.5px, 13.5px, 22px, rgba shadows) in the
stylesheets. Area-by-area sweeps are moving them onto tokens. Until an area
is swept:
- **Don't copy old literal values from neighbouring code.** Match the token
  this file names, even if the line above uses a literal.
- When you touch a rule for another reason, tokenising it in the same change
  is welcome; a pure restyle of an area belongs in its sweep.
- If a needed value has no token, raise it rather than inventing a one-off;
  adding a token means changing `tokens.css` and this file together.
