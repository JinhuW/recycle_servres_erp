---
id: RS-743
title: Payments and RMB Flow: correct currency, guarded links and ignores
type: bug
status: done
priority: P1
created: 2026-12-21
reporter: jinhu
branch: JinhuW/rs-743-payments
pr: 1438
version: 1.539.0
related: []
---

## Ask

> work as an expertise as a PM and UI UX design.
>
> Review all UI deisgn of my ERP syste by using the playwright and provide some UI improvement ideas.
>
> Pls fan out as much as possible agents to accelerate the overall review progress.

> Pls make sure you will review both for manager and purchaser view.

> go ahead and fix all of them.

## Context

The review found a EUR payment shown as "−$950.00" (`fmtSigned` ignores currency in `DesktopPayments.tsx`); linking a $1,499.99 payment to a $1,278.80 PO happens in one click with no warning or undo; Sync with no bank connection shows a green ✓; an ignore rule's preview count differs from what it applies and it swept up a disputed payment; Ignore is one click with no undo; deleting an internal transaction asks nothing; RMB Flow rows round the rate to 6.70 while 6.7038 is stored; column headers don't name their currency; Clients validates with a server error modal.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [x] Every payment amount is formatted in its own currency.
- [x] The link picker shows each candidate's difference from the payment, ranks by closeness, asks to confirm above a tolerance, and the link toast offers Undo.
- [x] Sync with no bank connected shows a warning, and the empty list says the bank isn't connected.
- [x] Ignore shows an Undo toast and is not a one-hover button next to Link.
- [x] An ignore rule's preview count equals what it applies, short patterns are refused, and disputed or pending rows are never auto-ignored (backend, with tests).
- [x] New internal transaction opens a form before saving; Delete record asks to confirm.
- [x] FX rates show 4 decimals everywhere; money column headers name their currency; a partial payment is not shown as an error.
- [x] Clients: empty name is an inline error; plural forms are right.

## Notes

- Link tolerance is $1 against what the order still expects (its figure less
  what is already linked). Below it no confirm; above it a confirm that names
  both figures and offers a short payment as a part payment.
- Undo of a link calls `/unlink` with `undo: true`: no auto-link tombstone,
  and the PO transaction ID the link filled is emptied if it still names the
  payment. Undo of an ignore is a plain `/unignore`, which leaves no tombstone
  on a hand-ignored row.
- Ignore-rule counts (`preview.count`, `rule.matched`, `ignored`, `restored`)
  are now in payments, not transactions.
- A partial payment in the RMB Flow is a book total below the record's figure;
  over by more than 2% keeps the red !.

## Out of scope

—
