# Access control: roles, tabs and extras

What a manager can control about who sees what in the ERP, as of release 1.
For a manager or a new teammate. The QA guide that checks each point in a
browser is [qa/access-control-release-1.md](qa/access-control-release-1.md).
The design behind it is
[superpowers/specs/2026-12-17-member-access-control-design.md](superpowers/specs/2026-12-17-member-access-control-design.md).

## In one paragraph

Every member has one **role**. A role is a named set of **tabs**. A member can
open the tabs their role gives, plus any **extra** tabs a manager gave to them
alone. Everything else is hidden in the menu, and once access limits are on
it is also refused by the server, so typing an address does not get around
it. Release 1 ships with limits being tested: the server only logs what it
would refuse until the owner turns them on (see *Two modes, and the
rollout*). Managers edit roles on **Settings ▸ Roles** and a member's role and
extras on **Settings ▸ Members**.

## Roles

There are three built-in roles. They can be edited (except Manager) but not
deleted.

| Role | Starts with |
| --- | --- |
| Manager | Every tab and every admin right. Locked: its set can't be changed. |
| Purchaser | Analysis, Actions, Purchase orders, Clients, Leads › Reddit, Market value, Monitors › Facebook. These work as they did before release 1. |
| eBay operator (shown as "eBay") | eBay only. The eBay page has no phone version. |

A manager can make more roles, such as an "Accountant" that can read Payments
and RMB Flow. A new role starts with nothing. A role that someone holds,
archived members included, can't be deleted; move them first.

![Settings ▸ Roles](qa/access-control-release-1/roles-manager-locked.png)

## The 20 tabs a role can give

Each switch on the Roles screen is one tab, except **Costs and prices**, which
is a part of Inventory › Stock and sits under it. The label next to it says what a
member who is not a Manager gets from it today:

- **Can work**: the tab as purchasers (or the eBay operator) have always had
  it. They can create and edit their own records there. Transfers is the
  exception: a member creates and receives transfers, and discarding or
  re-opening one stays with a Manager.
- **View only**: they can read the page and open its records, but every
  button that changes something is gone, and the page says
  "View only. Ask a manager to make changes." under its title.
- **Shows costs and prices**: the page shows cost, price and profit figures
  to anyone who holds it. Give these with care.

| Area | Tab | What it gives | Shows costs and prices |
| --- | --- | --- | --- |
| Workspace | Analysis | Can work | |
| | Actions | Can work | |
| | Purchase orders | Can work | |
| | Clients | Can work | |
| | Leads › Reddit | Can work | |
| | Leads › Website | View only | |
| | Leads › Facebook | View only | |
| | Market value | Can work | |
| | Inventory › Stock | View only | Only with the next switch |
| | – Costs and prices | View only | Yes |
| | Inventory › Data | View only | Yes |
| | Sell orders › Orders | View only | Yes |
| | Sell orders › After-sales | View only | Yes |
| | eBay | Can work | |
| | Transfers | Can work | |
| Oversight | Activity | View only | Yes |
| | Accounting › Payments | View only | Yes |
| | Accounting › RMB Flow | View only | Yes |
| | Monitors › Facebook | Can work | |
| | Monitors › Reddit | View only | |
| | Monitors › WeChat | View only | |

Home and Settings (Account and Connectors) are there for every member except
one who holds eBay and nothing else: that member gets the eBay page alone, with
no Home and no Settings, and on a phone a note that eBay is on desktop. Home
shows only the parts of the tabs a member holds; with no tab at all it says
"Your role doesn't open any pages yet. Ask a manager for access."

## A warehouse role without costs

Since v1.529.0 a role can work with the stock without learning what it cost.
On Settings ▸ Roles make a role, for example "Warehouse", and switch on:

- **Inventory › Stock**, and leave **Costs and prices** under it off;
- **Transfers**.

Its members see every item, its quantity, warehouse and status. Unit cost,
sell price, profit and margin are missing from the list, the item page, the
history, the Excel export and the phone. They move stock between warehouses and
confirm that a transfer arrived. Quantities, statuses and prices stay with a
Manager.

Leave the tabs marked **Shows costs and prices** off, and Purchase orders,
Market value and Analysis too: they show prices of their own. Costs and prices
can only be on while Stock is, and can be given to one member as an extra.

## Manager-only rights

Three rights are not switches. Only the built-in Manager role has them:

- **Manage roles and access**: Settings ▸ Members and Settings ▸ Roles.
- **Workspace settings**: every other Settings section except Account and
  Connectors.
- **Fleet control**: starting, stopping and changing Facebook workers.

## Extras

An extra is one tab given to one member on top of their role. Use it when one
person needs one more page and making a new role would be overkill.

- Give or remove extras in Settings ▸ Members ▸ the member's edit button ▸
  **Access** tab. Switches marked **From role** come with the role and can't
  be turned off there.
- The member list shows the role with "+N extra" when someone has extras.
- **Changing a member's role clears their extras.** The Access tab warns you
  before you save: "Changing the role clears … extra access: …".
- A manager has every tab already, so a manager can't be given extras.

![A member's Access tab](qa/access-control-release-1/member-access-tab.png)

### The eBay desk

What used to be the "+ eBay" switch on a purchaser is now the **eBay** extra.
It is the only extra that can be given while access limits are being tested
(see *Two modes* below).

## What a member sees

- **Menus.** The desktop sidebar and the phone tab bar show only the tabs the
  member holds. On the phone, tabs without a phone page (Payments, eBay) don't
  appear.
- **Addresses they don't hold.** Opening a page by address, or a link to a
  record in a tab they don't hold, lands on Home. No error dialog.
- **Another member's purchase order.** As before release 1, a purchaser who
  opens someone else's PO lands on the PO list with
  "You don't have access to this purchase order."
- **View-only pages.** The note "View only. Ask a manager to make changes."
  shows under the title. Records open read only. Addresses of screens that
  only write send them back: a sell order's edit or pack screen goes to the
  sell order, `/after-sales/new` to the After-sales list,
  `/accounting/review` to RMB Flow, and Facebook leads Settings to Chats.
- **The role name.** The sidebar, the top bar and Settings ▸ Account show the
  member's role, custom ones included.

![A view-only sell order](qa/access-control-release-1/view-only-sell-order.png)

## When a change takes effect

The server reads a member's access on every request, so a change counts from
the next thing their app asks for. For someone who has the app open:

- **A tab taken away** closes at their next click that needs it. The app
  re-reads the member's access once, moves them to Home if they were on that
  page, and removes the tab from the menu. No error dialog. Unsaved typing on
  a page they keep stays.
- **A tab added** appears when they come back to the window (switching tabs
  or windows), or on a reload. The re-read happens at most once every ten
  seconds.
- When a change both adds and takes away (say a role swap), the additions
  wait until the next click that needs a removed tab, or a reload. This keeps
  the app from moving someone off a page they are typing on.
- A tab they lose also stops the connectors they approved (see *Connectors*).

## Preview as any role

A manager can see the app as any role, to check what its members see.

- At sign-in, a manager picks how to continue: "Continue as Manager", or as
  any other role. A link they opened before signing in is kept when they
  choose Manager.
- Later: on the desktop, the gear button at the bottom right (Tweaks) ▸
  **Role**; on the phone, **Profile ▸ Role**.
- A banner says "Previewing as <role>." with **Leave preview**.
- What they see and read follows the role. The reads already converted to
  accesses (sell orders, activity, payments and the rest) answer only what
  the role reads even while limits only log; once limits are on, every other
  read outside the role is refused too. What they save is still saved as
  themselves, the manager: a PO they move to Done during a preview is really
  Done.
- While previewing, the role lists offer Manager, the built-in roles and the
  current role. To switch between two custom roles, leave the preview first.

![Preview banner](qa/access-control-release-1/preview-banner-desktop.png)

## Sign out everywhere

Settings ▸ Members ▸ the member's edit button ▸ **Security** tab ▸
**Sign out everywhere**. It ends every browser and phone sign-in of that
member and every connector they approved. Their password still works, so they
can sign in again straight away. Use it for a lost laptop or phone.

A manager can do it to themself too. The dialog then says
"Sign yourself out everywhere?" and the current session ends as well.

![Sign out everywhere](qa/access-control-release-1/sign-out-everywhere-confirm.png)

## History

Every change is recorded with who made it and when: a role created, renamed,
edited or deleted, a member moved to another role, extras given or taken
away, and a sign-out everywhere. The Roles screen shows a role's history under
its tabs; a member's Access tab shows theirs. Changes made by the test-user
script show "System" as who did it.

## Two modes, and the rollout

Access limits have two modes, switched on Settings ▸ Roles:

- **Being tested** ("Access limits are being tested. Nothing is refused
  yet."). The server logs what it would refuse but lets it through. New
  roles can't be made and no role or member can be given more; only the eBay
  desk can be given. Release 1 ships in this mode, so nobody's access changes
  on release day.
- **On** ("Access limits are on."). The server refuses anything a member's
  role and extras don't give. Managers keep everything, and purchasers and
  the eBay operator keep exactly what they had, so turning it on takes
  nothing from anyone.

The plan: the logs are watched for seven days. When a week goes by with no
surprise in them, the owner presses **Turn on access limits**. Only after that
can custom roles and extras be used.

Limits can be turned off again only while nothing custom is in use: no member
on a custom role, no extra other than the eBay desk, and Purchaser and eBay
operator giving what they gave at the start. Otherwise the app says
"Access limits can't be turned off while they are in use: …".

## Rules that protect the workspace

- At least one active Manager always remains. Demoting the last one is
  refused: "This would leave no active Manager. Make someone else a Manager
  first."
- A role in use can't be deleted: "… still has members, archived ones
  included. Move them to another role first."
- Saving a role names the members it affects and what they gain and lose
  before anything is saved.
- A manager who moves themself off Manager can't give extras in the same
  save; another manager adds them afterwards.

![Saving a role names its members](qa/access-control-release-1/role-save-confirm-members.png)

## Connectors

Connectors (Claude, ChatGPT and other MCP clients, set up on Settings ▸
Connectors) follow the same tabs:

- A permission a connector asks for needs the matching tab. Non-managers can
  approve only market prices (`market:read`), and only if they hold Market
  value. For a member without it, Settings ▸ Connectors says their role gives
  a connector nothing to read yet.
- Losing a tab ends the connectors that member approved; they approve them
  again with what they still hold.
- `erp:sql` needs the full Manager set.
- Service clients (memtrade, the Facebook chat bridge and others with no
  person behind them) are created and listed only by the built-in Manager
  role. No role limits them.

## What release 1 does not do yet

Release 1 covers tabs and reading. Later releases add, area by area:

- **Working in manager tabs.** A non-Manager given a manager tab (Sell
  orders, Payments, Inventory and the other "View only" ones) can read it
  but not change anything there. Writing stays a Manager's
  until that area is converted: Sell orders and After-sales next, then
  Payments and RMB Flow, then Inventory, then the rest. Transfers was opened
  in v1.529.0.
- **Deciding.** Closing and signing off sell orders, approving POs and
  reviewing RMB entries become their own switches later. Today every active
  Manager is a required sell-order signer and RMB holder.
- **Costs as a switch in the other tabs.** Only Inventory › Stock has one.
  Sell orders, Payments and the other marked tabs show their figures to
  whoever holds them.
- **Links to purchase orders for custom roles.** A custom role that holds
  Purchase orders gets no links to PO pages from other tabs yet; the PO
  number shows as plain text.
- **Payments on the phone.** Payments has no phone page, for anyone.
- **Role cards.** The built-in role cards on a member's Access tab keep their
  old one-line descriptions even after the role's tabs are edited.
- **Receipts and attachments** are public file addresses outside the API. A
  link saved earlier keeps working after access is lost.
