# Member access control: tabs now, features later

Status: draft, awaiting owner approval.

## Intent

The owner asked for "access control for each users", at tab level or better.
Offered (A) tabs on/off per person, (B) a role plus a level per area, (C)
custom roles, they chose: "Let we start with A. But for long term. for long
term features access can be editable from member control."

So: ship per-member tab switches, on a model where a finer feature switch is
one more entry in the same list, edited on the same member screen.

They have not said who the first restricted or extended member is.

## Goals

- On Settings ▸ Members, someone allowed to can turn each tab on or off for
  one member, in either direction from the role's default.
- The server enforces it on API calls, links, exports and connectors. Hiding
  the sidebar entry is a courtesy, not the control.
- Nobody's access changes on release day.
- A feature switch added later needs a registry entry and its checks, with no
  schema or screen redesign.

## Non-goals (this step)

- View versus Work levels, hiding costs inside a tab, own versus everyone's
  records. Each is a future feature switch.
- Custom roles. Editing the eBay operator's access: that role stays its one
  desk. A purchaser plus the eBay tab covers the mixed case.

## Anti-goals

- A switch that hides a tab while its data still answers by URL.
- A second permission system beside roles that each route invents for itself.
- A restricted manager being able to restore their own access.

## Approaches

- **A. Tab on/off per member. Chosen by the owner**, as a start. Simplest.
  Trade-off they were told of: costs still show inside an allowed tab.
- **B. Role plus Off/View/Work per area.** Covers more, more server work.
- **C. Custom roles with a permission per action.** Too many switches for a
  small team.

## The model

**Registry.** `packages/shared/src/access.ts` lists every switch: key, label
key, sidebar group, the roles that have it by default, and an optional parent
key. Today every entry is a tab. Later, `sellorders.export` or `costs.view` is
another entry, shown indented under its parent. A child is off when its parent
is off. Both apps read this list; `desktopNav.ts` stops carrying its own roles.

**Storage.** `users.access text[]`, nullable.

- `NULL`: the member follows their role. Everyone starts here.
- An array: exactly these switches are on. Anything absent is off, so a tab
  added later starts off for a customised member.
- Saving a set equal to the role's default stores `NULL`.
- Changing a member's role resets it to `NULL`.
- A release that splits an existing ability into a new switch must add the new
  key, in its migration, to every customised member holding the parent.
  Otherwise they lose something they had.

`users.ebay_access` becomes the `ebay` switch: the migration writes each such
purchaser's array, readers move over, and the column is dropped a release
later.

**One helper**, `can(user, key)`, resolves role default, array and parent. New
code asks `can(...)`, not `role === 'manager'`, for anything on the list.

## The switches

| Switch | Covers | Default |
| --- | --- | --- |
| Analysis | Analysis | manager, purchaser |
| Actions | Actions | manager, purchaser |
| Purchase orders | Purchase orders, Submit, Shipping, scans | manager, purchaser |
| Clients | Clients | manager, purchaser |
| Reddit leads | Leads ▸ Reddit | manager, purchaser |
| Website leads | Leads ▸ Website | manager |
| Facebook chats | Leads ▸ Facebook | manager |
| Market | Market | manager, purchaser |
| Inventory | Stock list | manager |
| Inventory data | Cost analysis | manager |
| Sell orders | Sell orders, Pack mode | manager |
| After-sales | After-sales | manager |
| eBay | The eBay desk | manager, ebay |
| Transfers | Transfers | manager |
| Activity | Activity | manager |
| Payments | Payments, Internal transactions | manager |
| RMB Flow | RMB Flow and its review | manager |
| Facebook fleet | Monitors ▸ Facebook | manager, purchaser |
| Reddit tracker | Monitors ▸ Reddit | manager |
| WeChat market | Monitors ▸ WeChat | manager |
| Company settings | The admin sections of Settings | manager |
| Members and access | Members, this screen, service clients | manager |

Home and a person's own Settings (account, their connectors) are always on.
Submit and Purchase orders share one switch because they write through the
same calls.

## Enforcement

1. **A central gate** runs right after `authMiddleware` has the user,
   including for calls the MCP bridge makes. A table maps each API prefix
   (longest match wins, method where needed) to the switches that may use it.
   The call passes if the member has any of them, else 403.
   - Shared lookups name several owners: the Market part lookup also serves
     Purchase orders and Inventory.
   - Paths every signed-in page needs (own profile, lookups, warehouses read,
     member names, notifications) are marked `shared`.
   - A path in neither list is refused. A test walks the app's registered
     routes and fails on an unlisted one, so a new route cannot be forgotten.
2. **Handlers.** Only tabs that are manager-only today change: their
   "manager only" checks become `can(...)`, up to the limit in *Open
   questions* 1. In a tab purchasers already have (Purchase orders, Market,
   Facebook fleet and so on), manager-only actions stay on the manager role,
   so release day widens nobody. (My call.)
   Purchasers can already read and lightly edit their own lots, without cost,
   through the inventory calls. That stays, and belongs to the Purchase orders
   switch; the Inventory switch is the full stock list. (My call.)
   **Responses that mix areas are filtered on the server**, not only hidden:
   Home, PO detail and list, and Activity leave out payment, RMB, sale and
   eBay data whose switch is off. Analysis is company-wide by nature: its
   switch covers everything it shows. (From the owner's "also limit in the
   api level".)
   Manager notifications carry the switch they belong to and skip managers
   who have it off. A purchaser given a tab gets no manager alerts. (My call.)
3. **What a switch never grants.** These stay with the manager role:
   - sell-order sign-offs, PO review and approval, being a payer or a holder
     in the RMB books;
   - anything that can start, restart or re-login a Facebook worker;
   - API keys and secrets.
4. **Connectors.** The role limit stays: a non-manager's connector still gets
   market prices only, whatever tabs they are given. For a manager, a scope
   also needs its tab. (My call.) `erp:sql` reads across every
   area, so it needs a manager whose access is not customised. Turning
   something off revokes the member's connector tokens, as a demotion does.

Access is read from the user's row on every request, so a change applies on
the member's next call with no sign-out. The open page learns of it when it
next reloads the user, or when a call answers 403.

## Who may change access

- Only a member with **Members and access**.
- Nobody edits their own access.
- The last active holder cannot lose it. This joins the last-manager check
  and uses the same lock.
- A purchaser cannot be given **Members and access** or **Company settings**.
- Nobody can grant a switch they do not hold.
- Only a manager with full access can create a manager, make someone a manager,
  or change another manager's account or password. Otherwise a restricted
  manager could make or take over an unrestricted account. (My call.)

Duties do not follow tabs. A manager whose Sell orders tab is off is still a
required sign-off, so the screen warns when that switch is turned off, and
suggests the purchaser role plus the tabs they need.

## The screen

Settings ▸ Members ▸ a member gains an **Access** tab beside Role:

    Alex   Purchaser                       [Reset to role]

    Workspace
      Purchase orders                 [on ]
      Market                          [on ]
      Inventory                       [off]
      Sell orders                     [on ]   changed
         Shows prices and costs on every sell order
    Oversight
      Payments                        [off]
      RMB Flow                        [off]

- Switches are grouped as the sidebar is. One that differs from the role says
  "changed".
- A switch that exposes company-wide money carries a one-line note.
- The members list marks a customised member "Custom access".
- The eBay switch moves here from the Role tab.
- Works in English and Chinese.

Elsewhere, for a tab that is off: no sidebar or phone tab entry, no Home card
or badge, and no section on another page (the payments block on a PO). Links
to it go to Home. Sections disappear; they do not show an error.

## History

`member_access_events`: who changed whom, when, and the sets before and after.
Shown as a short list at the foot of the Access tab.

## Later, on the same screen

In the order I would add them: See costs and profit; View versus Work on Sell
orders, Inventory and Payments; whose records; exports.

## Known limit

Receipts and attachments are public file addresses outside the API. Losing a
tab stops someone getting new addresses; one they saved earlier keeps working.
Closing that means serving files through the API: separate work.

## Open questions for the owner

1. What may a purchaser do in a manager tab they are given? Proposed: see it
   and do day-to-day work (create and edit). Closing, deleting, voiding,
   reviewing and approving stay with managers.
2. Is the staged route to custom roles the plan? Proposed stages: tabs;
   feature switches; costs and profit; named roles over a base role.

## Left to the builder

File layout, the exact prefix table, copy, and test organisation, provided the
tests cover: the unlisted-route check, each switch off for a manager and on
for a purchaser, connector access, the last-holder race, and that every role's
access before and after the release is the same.
