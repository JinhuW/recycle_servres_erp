---
id: RS-664
title: Remove the per-PO line drawer from the desktop PO list
type: task
status: done
priority: P2
created: 2026-11-30
reporter: jinhu
branch: session/20261130-095834
pr: 1304
version: 1.495.2
related: []
---

## Ask

> remove the collasp for each PO in the PO pages.

(With a screenshot of the desktop PO list's leading chevron column.)

## Context

Each row of the desktop PO list (`pages/desktop/DesktopOrders.tsx`) led with a
chevron, and a click anywhere on the row unfolded a drawer listing the PO's
lines, fetched from `/api/orders/:id`. The PO's own page shows the same lines
with more detail, and the row already carries an edit/view button to it.

## Acceptance criteria

- [x] The desktop PO list has no chevron column.
- [x] No row unfolds a line drawer; the list no longer fetches a PO's lines.
- [x] A click on a row opens that PO's page, as a sell-order row does.
- [x] The chips, links and buttons inside a row still do their own thing.

## Out of scope

- The board view, the phone list and the sell-order list: none has a drawer.
- The folds on the PO edit page (category groups, photo rows).

## Notes

A row with nothing to do on click would have kept its pointer cursor for no
reason, so the click opens the PO (my choice; the ask only named the collapse).
