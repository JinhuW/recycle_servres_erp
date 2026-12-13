---
id: RS-706
title: Ask to move the PO to Done after a commission payment
type: story
status: done
priority: P2
created: 2026-12-06
reporter: jinhu
branch: feat/commission-ask-done
pr: "#1371"
version: 1.513.0
related: []
---

## Ask

> Once manager create an comission payment to a PO. It shoudl also ask if he want to move to done.

## Context

A manager pays a PO's commission at Ready to Pay, either as an RMB Flow entry
(Create payment) or by linking a Business Account transaction. Moving the PO
to Done is then a separate click on Mark as Done, which is easy to forget.
Since v1.345.0, Ready to Pay → Done already treats a live commission payment
as the evidence it needs, so asking at the moment the payment lands costs the
manager one click.

## Acceptance criteria

- [x] On a PO at Ready to Pay, a manager who creates a paid-out RMB commission
      entry or links a Business Account commission is asked whether to move
      the PO to Done (Move to Done / Not now).
- [x] Move to Done goes through the page's own advance path (desktop
      `advanceTo('Done')`, phone `advance()`), so its checks still hold; the
      Done screenshot dialog is skipped because the payment now exists.
- [x] No ask at any other stage, when Done is not a move the user may make,
      when an existing entry is edited, or when the saved entry is not a
      paid-out commission.
- [x] Not now leaves the PO at Ready to Pay. Both shells. EN + ZH strings.

## Out of scope

Moving to Done without asking; asking before Ready to Pay (Done is not the
next step there); cost payments.
