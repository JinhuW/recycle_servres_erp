# Inventory › Stock › Costs and prices

Status: approved by the owner on 2026-12-19. Extends
[the access-control design](2026-12-17-member-access-control-design.md).

## Intent

> I would like to create a new role for warehouse management and i don't want
> them to see the cost. [...] i hope the price can be congtrolled by the access.

> But the cost seem to be only needed in the warehouse? May be works a
> subaccess in the inventory -> cost

> yes. They should be able to confirm it.

Warehouse staff do their job in the ERP without learning what stock cost. They
can confirm that a transfer arrived.

## Approaches

- **A sub-access under Inventory › Stock. Picked by the owner.** Stock is the
  one page this role needs that has money on it.
- **A workspace-wide "See costs and prices" switch** (`costs.view` in the
  earlier design). Six of the eight money tabs would have ignored it.
- **A fixed Warehouse role in code.** The next role like it needs a release.

## Design

- **`inventory_costs.view`**, "Costs and prices", `needs: 'inventory.view'`.
  Held without Stock it counts for nothing, and a save drops it.
- **Without it**, a holder of Stock gets no unit cost, sell price, profit or
  margin, and no market price lookup. The API leaves the keys out: list, rows,
  products, record, export, history and Activity's inventory rows. History
  leaves the price and cost edits out whole. A sort by cost or sell price is
  ignored, since the order would give the ranking away.
- **A reader of only their own lots** (a purchaser) is unchanged: sell price
  yes, cost no.
- **`transfers.view` becomes "Can work"**: create and receive. Creating also
  takes Stock, where the lots are picked. Reopening and discarding stay a
  Manager's. The tab shows no money, so it loses the yellow label.
- **Migration**: every role and member holding `inventory.view` gets the new
  key, so nobody's view changes on release day.

## Non-goals

- Costs inside the other money tabs. Each gets its own sub-access if needed.
- Shelf locations. The ERP has no such field.
- Purchase order receiving or approval by a warehouse role.

## Left to the builder

Labels, and how the switch is drawn under its tab.
