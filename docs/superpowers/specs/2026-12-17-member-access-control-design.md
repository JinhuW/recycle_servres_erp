# Access control: accesses, roles and extras

Status: draft, awaiting owner approval. Replaces the per-member tab switches of
the first draft (678ac774).

## Intent

The owner, in order:

> help me design an find grand access control for each users. It can be limited
> to the tab level. or you can choose a better approach

> Let we start with A. But for long term. for long term features access can be
> editable from member control.

> pls also limit in the api level

> There is a set of access, which is manager only which is purchaser only, or
> which is account only. I can manager which role has which type of access.
> Role is only a set of access group. But we can add more access on it.

Reading: an **access** is one ability. A **role** is a named, editable set of
them. A **member** has one role, plus extra accesses given to that account.
"Account only" is read as either an accountant's set or one given to a single
account; the model does both. The tabs still ship first.

## Goals

- A manager edits which accesses a role has, and can create roles.
- A manager can give one member an extra access on top of their role.
- The API enforces every access. The pages only reflect it.
- Nobody's access changes on release day.

## Non-goals

- A switch per API call (about 450). Accesses are grouped by feature.
- Several roles per member, or per-member removals. To give someone less, give
  them a smaller role. "Role plus extras" keeps the answer to "why can they
  see this?" one line long.
- Creating accesses on screen. The list is code, because each needs a check.

## Anti-goals

- An access shown on screen that the API does not enforce yet.
- A tab hidden while its data still answers by URL.
- Someone granting themselves what they were not given.

## Approaches

- **A. Tab on/off per member.** The owner's starting point. Simple, but every
  person is configured by hand, and changing a role changes nobody.
- **B. Role plus a level per area.** Better, but roles stay fixed in code.
- **C. Editable roles as sets of accesses, plus extras per member. Picked by
  the owner** for the long term, in their own words above. Most work, so it
  ships in stages, starting with A's tabs. Grouped by feature, not per action.

## The model

**Accesses** live in `packages/shared/src/access.ts`: key, area, label and note
keys, and which built-in roles start with it. Both apps read it.

| Kind | Examples |
| --- | --- |
| View an area | `sellorders.view`, `payments.view`, `market.view` |
| Work in it | `sellorders.edit`, `inventory.edit`, `market.import` |
| Decide | `sellorders.close`, `sellorders.signoff`, `orders.approve`, `rmb.review` |
| Data | `costs.view`, `records.all` (everyone's records, not only their own) |
| Admin | `access.manage`, `settings.manage`, `keys.manage`, `fleet.control` |

Holding `x.edit` implies `x.view`. Expect about 25 areas and 60 accesses when
all stages are done.

**Tables.** `roles` (name, base type, built-in flag), `role_access` (role,
access), `member_access` (member, extra access, who gave it), `users.role_id`.
Effective access = the role's set plus the extras.

**Built-in roles**: Manager, Purchaser, eBay operator. They can be edited but
not deleted. Their starting sets match today's behaviour exactly; today's
"+ eBay" becomes an extra.

**Base type.** Each role keeps one of today's three types, stored in the
existing `users.role`, for rules not converted yet. A new role picks its base.
It goes away when the last rule is converted.

**Duties become accesses.** Today every active manager is a required sell-order
sign-off and RMB holder. With `sellorders.signoff` and `rmb.holder`, a role
without them is not asked.

**A newly added access** goes to the Manager role only. Splitting an existing
ability gives the new piece, in its migration, to every role and member that
had the original.

`can(user, key)` is the only question code asks.

## Enforcement

1. **Central gate**, right after the API knows the user, connectors included.
   A table maps each API path and method to the accesses that allow it; any
   one is enough, else 403. Paths every page needs are marked `shared`. An
   unlisted path is refused, and a test walks the registered routes so none is
   forgotten.
2. **Route checks** become `can(...)` area by area. Rules about a record's
   state stay.
3. **Mixed responses are filtered on the server**: Home, PO list and detail,
   Activity, and notifications leave out areas the member cannot view.
   Analysis is company-wide; its access covers all it shows.
4. **Connectors.** A scope needs its access too. Non-managers keep market
   prices only. `erp:sql` needs the full Manager set. Losing an access ends
   the member's connector tokens.
5. Access is read on every request, so a change applies on the next call.

Purchasers' view of their own lots, without cost, stays part of Purchase
orders. `inventory.view` is the full stock list.

## Who may change access

- Only holders of `access.manage`.
- Nobody can give, by role or extra, an access they do not hold. Nor can they
  edit, reset the password of, or assign a role to someone who holds more than
  they do.
- At least one active member always holds `access.manage`.
- Every change is logged with who, whom or which role, before and after.

## Screens

**Settings ▸ Roles** (new)

    Roles                 Accountant            2 members
    Manager        3
    Purchaser      6      Area            View  Work  Decide
    eBay operator  1      Sell orders     [x]   [ ]   [ ]
    Accountant     2      Payments        [x]   [x]   [ ]
    + New role            RMB Flow        [x]   [x]   [ ]
                          Inventory       [ ]   [ ]   [ ]
                          Data
                            See costs and profit    [x]
                            See everyone's records  [x]

Saving a role names the members it affects. A role in use cannot be deleted.

**Settings ▸ Members ▸ a member ▸ Access**: their role, what it gives (read
only), and "Extra access" to add or remove. Extras are marked. Change history
sits at the foot. The Security tab gains "Sign out everywhere" (my addition;
the owner has needed it once already).

## Stages

Each is a release and useful alone. The screens show only accesses the API
already enforces.

1. **Roles and tabs.** Roles screen, extras, the gate, and a View access per
   tab, plus `access.manage`, the log and "Sign out everywhere". Until stage
   2, a member whose base type is not Manager gets view only in a manager tab;
   Manager-based roles work as today in the tabs they have.
2. **Work and Decide**, for Sell orders, Inventory and Payments first.
3. **Costs and everyone's records.** Riskiest: about 30 server files handle
   cost or profit, so it ships alone. Before it, a tab that is on shows the
   costs in it, and the screen says so.
4. **The remaining areas**, then the base type goes.

## Known limit

Receipts and attachments are public file addresses outside the API. One saved
earlier keeps working after access is lost. Closing that is separate work.

## Left to the builder

File layout, the exact path table, final keys and copy, and test organisation,
provided tests cover: the unlisted-route check; built-in roles before and
after being identical; a role edit reaching its members; an extra added and
removed; granting more than you hold refused; the last `access.manage` holder
under a race; connector access.
