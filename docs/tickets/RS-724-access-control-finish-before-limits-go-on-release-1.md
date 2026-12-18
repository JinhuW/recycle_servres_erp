---
id: RS-724
title: Access control: finish before limits go on (release 1 follow-ups)
type: task
status: backlog
priority: P2
created: 2026-12-17
reporter: jinhu
branch:
pr:
version:
related: [RS-723]
---

## Ask

No separate request. These are the remaining parts of RS-723's asks, found by
its final review, that must land before the owner turns access limits on:

> pls also limit in the api level

> There is a set of access, which is manager only which is purchaser only, or
> which is account only. I can manager which role has which type of access.
> Role is only a set of access group. But we can add more access on it.

## Context

Release 1 (RS-723, v1.522.0) ships with the access gate in testing mode: it logs
what it would refuse and refuses nothing, and custom roles and extras other
than the eBay desk can't be saved until the owner presses **Turn on access
limits** (Settings ▸ Roles). The plan is to watch the production log for
`access gate would refuse` for seven days, then turn limits on. The items
below only matter once limits are on, so they belong in that week.

## Acceptance criteria

- [ ] Gate refusals have their own error body, so `tests/access-gate.test.ts`'s
      write walk can tell them from ownership 403s, and the walk checks both.
- [ ] After an access change, a refused call within 10 s of the last focus
      re-read still re-reads `/api/me` (no stale page, no extra Forbidden
      dialog).
- [ ] A refused background call for a feature just removed, while the member
      is on another page they still hold, shows no error dialog.
- [ ] Settings ▸ Roles asks before dropping unsaved edits on **New role** and on
      leaving the Roles section, as it already does when picking another role.
- [ ] The Roles and Members screens tell refusals apart by an error code from
      the API, not by matching English text, and only an access refusal is
      called "your own access changed".
- [ ] `/api/workspace/fx-rates`'s gate rule matches what its handler allows.
- [ ] `telegram_topic_id` is left out of Facebook-leads responses for readers
      without Manager access.
- [ ] Pages other than Activity that list a member's own POs link them for a
      custom role holding Purchase orders (Activity was done in 1.522.0).
- [ ] Every `access gate would refuse` line from the seven-day watch is either
      a new `GATE_RULES` row (shipped) or explained here.

## Out of scope

- The spec's later stages (Work and Decide in manager tabs, `costs.view`).
- Dropping `users.ebay_access`, the `ebayAccess` payload field and the
  `tweaks.rolePreview` key: the release after limits are on.
- Cosmetic minors: the comma-joined answers in `access-baseline.test.ts`, the
  connector consent card at 390 px, the dead own-lot branch in
  `DesktopInventory`/`DesktopInventoryEdit`, the "other changes were saved"
  wording when only extras changed, the PO status dialog's missing
  `role="dialog"`.

## Notes

- Triage of every deferred minor is in RS-723's final review; this ticket
  holds the "before limits go on" ones.
- Feature description: `docs/access-control.md`. QA guide:
  `docs/qa/access-control-release-1.md`.
