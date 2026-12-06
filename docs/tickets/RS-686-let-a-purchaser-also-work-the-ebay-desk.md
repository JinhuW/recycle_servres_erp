---
id: RS-686
title: Let a purchaser also work the eBay desk
type: story
status: done
priority: P2
created: 2026-12-05
reporter: jinhu
branch: feat/purchaser-ebay-access
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1346
version: 1.509.0
related: [RS-609]
---

## Ask

> Enable the Purchaser + ebay permission.

## Context

Each member has exactly one role (`users.role`: manager, purchaser or ebay,
0254). The eBay desk (`routes/ebay.ts`) was gated to `manager` and `ebay`, and
the `ebay` role sees nothing else (`authMiddleware`'s deny-by-default list). So
a purchaser who should also post and close eBay listings needed a second
account, or had to be made the eBay operator and lose the buying side.

## Acceptance criteria

- [x] A manager can turn on **eBay desk** for a purchaser on Settings → Members
      (the member's Role tab); the members list marks such a purchaser
      "+ eBay".
- [x] That purchaser sees eBay in the sidebar and can open `#/ebay`, on top of
      every page a purchaser already has.
- [x] The API lets them into `/api/ebay/*` with the eBay operator's rights:
      Send to eBay, cancel, end without eBay, the connection and price keys
      stay manager-only.
- [x] Turning it off closes the desk on the next request, with no sign-out.
- [x] Only a purchaser can be given it (400 otherwise), and moving a member
      off purchaser clears it.

## Out of scope

- A general per-member permission system: this is one flag for one desk.
- The phone shell: the eBay desk is desktop only, as it is for managers.
- OAuth/MCP scopes: the flag grants none.

## Notes

- `users.ebay_access` (0294) is read everywhere as
  `role = 'purchaser' AND ebay_access`, so a stale flag on another role means
  nothing.
- Backend gate: `requireEbayDesk` / `mayUseEbayDesk` in `lib/role.ts`.
  Frontend: the optional `ebayAccess` argument to `shownNav`, `roleMayOpen`
  and `desktopViewFor` (`lib/desktopNav.ts`).
