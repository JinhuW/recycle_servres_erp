# Batch V04: CSS design foundation, RS-687 (commit 80d86194, v1.510.0, unreleased)
Context: apps/frontend/src/styles/{tokens,desktop,phone,pwa}.css; DESIGN.md at apps/frontend/DESIGN.md. Diff: diffs/dev-to-main-css.diff. Load order matters: check apps/frontend/src/main.tsx and App.tsx imports (claimed: desktop.css imported via App.tsx before main.tsx imports tokens.css, so tokens.css rules come later in the bundle; verify how Vite orders CSS from these imports, including lazy chunks).

## DS-1  apps/frontend/src/styles/tokens.css:296 vs desktop.css:1091
Claim: new `.btn.ghost:hover:not(:disabled) { background: var(--bg-soft) }` has specificity (0,4,0) = `.sel-bar .btn.ghost:hover` (0,3,0)? -- verify the specificities exactly. Claimed: generic rule wins the background on the dark Inventory selection bar, text stays white -> label invisible on hover (DesktopInventory.tsx ~1004/1010 'Select all'/'Clear'); also `.bc-editbtn:hover` loses its mint hover.
## DS-2  tokens.css:264-266 vs desktop.css:4621
Claim: new `.btn { min-height: 32px }` overrides `.pk-printer-btn { min-height: 44px }` (same specificity, later in bundle) -> label-printer buttons in Pack/Box-check (LabelPrint.tsx ~437/449/460) shrink from 44px to 32px tap targets.
## DS-3  tokens.css:227, 281-284; desktop.css:90, 673 (and 806, 981, 1039, 1436); tokens.css 371, 393
Claim: :focus-visible rules set outline:none and show only --focus-ring (3px var(--accent-soft), ~1.1:1 contrast on white/bg-soft); .btn.primary/.accent/.ghost reset the accent border; .status-chip lost its 2px accent outline (main desktop.css ~668). Keyboard focus nearly invisible (WCAG 2.4.7/1.4.11).
## DS-4  tokens.css:297 (`.btn.sm { min-height: 26px; padding: 0 var(--space-2) }`, was padding 5px 10px) and `.btn` min-height 32
Claim: compact icon buttons and inline-sized buttons grow: DesktopSellOrders.tsx ~2291 `btn icon sm` style padding 2 (16x16 -> 16x26), DesktopTracker.tsx ~779 + facebookPool.css ~2133 (chips stretch), DesktopEditOrder.tsx ~1633 inline height 20 and OrderDetail.tsx ~1260 height 24 forced to 26; accounting.css ~437 wrapped labels touch border on phone.
## DS-5  desktop.css:1469-1483
Claim: `max-width: 100%` moved from `.settings-search` into the new `.settings-search:focus-within` rule (inserted before the old rule's last line), so at rest the 280px search box is uncapped and overflows narrow containers (MembersPanel.tsx ~124, CustomersPanel.tsx ~127, DesktopClients.tsx ~123), snapping to fit only on focus. Compare origin/main desktop.css.
## DS-6  desktop.css:647-648, 917, 1070 vs DESIGN.md ~184-185, ~258-259
Claim: CSS contradicts the DESIGN.md of the same commit: .card-title 13->14px (--text-md) and .card-sub 12->13px though DESIGN.md says --text-sm/--text-xs; toast radius --radius-md vs DESIGN.md --radius-lg; .sel-bar --radius-lg vs --radius-xl.
## DS-7  phone.css:904 and pwa.css:109 vs tokens.css:226
Claim: bottom sheets (.ph-sheet, .pwa-intro-sheet, anchored bottom:0) now use --shadow-lg (downward 0 24px 48px) instead of an upward shadow (main: 0 -8px 30px / 0 -10px 40px) -> no lift on their top edge.
## CV-3  docs/FEATURES.md ~5597-5599 vs phone.css ~631-632 and CHANGELOG [1.510.0]
Claim: RS-687 changed user-visible behaviour (phone fields 14px -> 16px so iOS no longer zooms; hover/focus/card shadows) but FEATURES.md was not edited (it still says every phone field is 14px). Root AGENTS.md: "If user-visible behaviour changed, edit docs/FEATURES.md and cite the new version."
