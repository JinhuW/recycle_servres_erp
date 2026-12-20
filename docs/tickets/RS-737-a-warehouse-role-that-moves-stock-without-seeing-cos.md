---
id: RS-737
title: A warehouse role that moves stock without seeing costs
type: story
status: done
priority: P2
created: 2026-12-19
reporter: jinhu
branch: feat/inventory-costs-access
pr: 1418
version: 1.529.0
related: [RS-723]
---

## Ask

> I would like to create a new role for warehouse management and i don't want them to see the cost. Think of the best apporach to manage them. i hope the price can be congtrolled by the access.

Sent with a screenshot of the *Inventory › Stock* switch on Settings ▸ Roles,
labelled "View only" and "Shows costs and prices". After a workspace-wide costs
switch was proposed:

> But the cost seem to be only needed in the warehouse? May be works a subaccess in the inventory -> cost

On the resulting design, with warehouse staff creating and receiving transfers:

> yes. They should be able to confirm it.

## Context

Roles became editable sets of tabs in v1.522.0 (RS-723), but Inventory › Stock
came with its costs, and Transfers was view only, so no role could do warehouse
work without seeing prices.

## Acceptance criteria

- [x] Settings ▸ Roles has Costs and prices under Inventory › Stock; it can be on only while Stock is
- [x] Stock without it shows every lot and no unit cost, sell price, profit or margin: list, item, history, Activity, export, phone
- [x] The API leaves those figures out, and sorting by them gives nothing away
- [x] Whoever held Stock before keeps its costs; purchasers' own lots are unchanged
- [x] With Stock and Transfers a member creates a transfer and confirms it arrived
- [x] Discarding and re-opening a transfer stay with a Manager

## Out of scope

- Shelf locations: the ERP has no such field.
- A costs switch inside the other tabs that show money.
- Changing quantities, statuses or prices, and receiving or approving POs.

## Notes

- "Confirm it" was read as confirming that a transfer arrived.
- Custom roles can be saved only once access limits are on (Settings ▸ Roles).
- Design: `docs/superpowers/specs/2026-12-19-inventory-costs-access-design.md`
