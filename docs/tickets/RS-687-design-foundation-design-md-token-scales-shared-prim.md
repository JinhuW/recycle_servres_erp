---
id: RS-687
title: Design foundation: DESIGN.md, token scales, shared primitives
type: task
status: done
priority: P2
created: 2026-12-06
reporter: jinhu
branch: feat/design-foundation
pr: "#1351"
version: 1.510.0
related: []
---

## Ask

> Introduce this: https://github.com/voltagent/awesome-design-md
>
> Then refine my entire ui design for erp system.
>
> (Direction chosen: "Refine current (Recommended)". Scope chosen: "Foundation PR first (Recommended)".)
>
> fan out agents to finish this

## Context

The ERP frontend had a sound token base (oklch colours with contrast notes, density modes) but had drifted: about 15k lines of CSS across 16 files, 2,812 inline `style={{}}` across 269 TSX files, 30 distinct font sizes (8px to 44px; 12, 12.5, 13 and 11.5px all common), 10+ radii, 96 distinct box-shadows, and about 160 hard-coded colours outside `:root`. Nothing written down said what the UI should look like.

awesome-design-md (voltagent) popularised `DESIGN.md`: a markdown design-system file that coding agents read alongside `AGENTS.md`. Its brand files describe marketing sites under a getdesign.md licence, so we use the format and write our own.

The owner chose to refine the current identity (Inter, near-white, teal profit accent) rather than adopt another brand's. Work is split into a foundation PR (this ticket) followed by area-by-area sweeps.

## Acceptance criteria

- [x] `apps/frontend/DESIGN.md` exists in the awesome-design-md structure (tokens, colours, type, layout, elevation, shapes, components, do's and don'ts) and `apps/frontend/AGENTS.md` points to it.
- [x] `tokens.css` `:root` defines a 7-step type scale (11/12/13/14/16/20/28), a 4px spacing scale, radii xs–xl + pill (4/6/8/12/16/999), four shadow levels, a focus ring, and motion tokens.
- [x] The shared primitives (buttons, inputs, seg, chips, popover, toggle, skeleton) read only scale tokens for size, radius, shadow and motion.
- [x] Primary and accent buttons keep a dark or accent fill on hover rather than turning light.
- [x] The shared desktop sections (shell, topbar, cards, KPIs, tables, modal, toasts, tabs, sidebar, selection bar, settings shell) use the scales. Tables have uppercase 2xs header cells, hairline rows and tabular numbers.
- [x] The phone and PWA shells use the scales, inputs stay at 16px or larger, and tap targets keep their size.
- [x] `vite build` and frontend tests pass. Before/after screenshots of 15 desktop and 3 phone screens were compared, against seed data.

## Out of scope

- The page-by-page sweep of inline styles and page-specific CSS (orders, sell orders, inventory, payments/accounting, leads/fleet, phone pages): follow-up tickets, one per area.
- A dark theme. It becomes cheap once colours all go through tokens, and is left for later.
- Adopting another brand's look: considered (Linear-, Ramp- and Retool-style) and declined by the owner.

## Notes

- Built by four parallel agents, each with its own files: DESIGN.md; `tokens.css` primitives; `desktop.css` shared sections; `phone.css` + `pwa.css`. The scales were written into `:root` first, so all four worked to the same contract.
- `.btn.primary`'s hover lifts toward white rather than darkening, because `--fg` is already near-black.
- The 18px meta-tag strip on phone order cards (warehouse, status, owner coin) stays at 10px / 8.5px, off the scale on purpose. At 11px the warehouse code was cut to an ellipsis on a 390px screen.
- Page-specific sections of `desktop.css` got only exact literal→token swaps. On `dev` they still hold 188 px font-sizes and 47 px radii for the sweeps to clear.
