---
id: RS-670
title: eBay app credentials set in the ERP UI
type: task
status: in-review
priority: P2
created: 2026-11-29
reporter: jinhu
branch: feat/ebay-app-credentials-ui
pr: 1300
version: 1.493.0
related: [RS-612, RS-640]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review 2026-11-29, finding EB-6. EBAY_CLIENT_ID, EBAY_CLIENT_SECRET,
EBAY_RU_NAME and EBAY_ENV are Railway variables, against AGENTS.md → Secrets
and configuration. EBAY_ENV fails open: any typo selects the sandbox.

## Acceptance criteria

- [ ] Settings ▸ eBay has an app card: environment, App ID, Cert ID, RuName; the Cert ID is sealed and only its last 4 are ever returned.
- [ ] Save tests the keys with eBay's client-credentials grant and applies without a restart.
- [ ] The env values are imported once at boot, before the server listens; a UI value always wins; an unknown EBAY_ENV is refused, not read as sandbox.
- [ ] The prod→dev scrub empties the table and the import marker; sync-scrub.test.ts covers it.
- [ ] The sync loop always runs and does nothing while unconfigured.

## Out of scope

Deleting the Railway variables (the owner does that after checking the card). Policy pickers.

## Notes

Not merged on purpose: the boot import refuses an EBAY_ENV that is not exactly
`sandbox` or `production` (any case), and prod's current value has to be
confirmed by the owner first. If prod's value is anything else, prod has been
talking to the sandbox hosts, the import stores nothing, and eBay shows as not
set up until the keys are entered on the card.
