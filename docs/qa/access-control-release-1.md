# QA guide: access control, release 1

How to check roles, tabs, extras, preview and sign-out in a browser. Each case
says who signs in, at what size, what to do and what you should see. Mark
each one Pass or Fail. What the feature is for:
[../access-control.md](../access-control.md).

Run everything on your own computer against a local database. Never on dev
or production: dev's database is replaced from production every night, and
the test-user script refuses any database that isn't local.

## Setup

### 1. The local stack

From the repo root:

1. `pnpm install`
2. A Postgres on your own computer. The compose Postgres publishes no port
   to the host, so the quickest way is a throwaway one (Docker running; the
   port 55498 is only an example of a free one, never 5432, 5433 or 55432):

   ```sh
   docker run -d --rm --name erp-qa-pg -e POSTGRES_USER=qa -e POSTGRES_PASSWORD=qa \
     -e POSTGRES_DB=erp_qa -p 127.0.0.1:55498:5432 postgres:18-alpine
   ```

   README.md (*Host-side dev loop*) shows the other way: the compose Postgres
   re-published on 127.0.0.1 by a `docker-compose.override.yml`.
   Then a repo-root `.env` with at least
   `DATABASE_URL=postgres://qa:qa@127.0.0.1:55498/erp_qa` and
   `JWT_SECRET=<anything>`. Leave `COORDINATOR_*` and `TRACKER_*` unset.
3. `pnpm db:reset` — drops every table, migrates and loads the demo data.
   (On a new, empty database: `pnpm db:migrate`, then `pnpm db:seed`.)
4. `pnpm dev` — the API on http://localhost:8787 and the app on
   http://localhost:5173. Open the app there.

### 2. The test users

Run `pnpm db:seed:access`. It prints a table of the test users. All
passwords are `demo`.

On a fresh database access limits are still being tested, so this first run
only gives Priya the eBay desk and adds sample records. It ends with
"Not done while access limits are being tested: diego@…, yuki@…, lina@…,
omar@…". That is expected: case A3 turns limits on, and then you run the
script again (case A4).

The script can be run at any time, and it changes nothing that is already
right. It puts back:

- each test user's role and extras (Alex and Sofia back to Manager too);
- the tabs of Accountant, Warehouse viewer and Empty role, found by name;
- a sample record that is missing.

It does not put back:

- what Purchaser and eBay operator give (put a tab you took away back by
  hand, as in G2);
- a custom role you renamed: it makes a new role with the old name and moves
  the test user to it, and the renamed one stays;
- a sample record a case changed, such as Alex's PO after I3;
- the mode: it never turns limits on unless you add `--limits-on`, and never
  turns them off.

To start clean, run `pnpm db:reset`, then the script.

Like `pnpm db:seed`, the script works only on a local database (localhost,
127.0.0.1 or `postgres`) and refuses when `NODE_ENV` is production.
`ALLOW_DESTRUCTIVE_SEED=true` unlocks it as well as `db:seed`, so never leave
that set.

| Email | Password | Role | Extras | What it is for |
| --- | --- | --- | --- | --- |
| alex@recycleservers.io | demo | Manager | – | Edits roles and members, previews |
| sofia@recycleservers.io | demo | Manager | – | Second Manager: last-manager refusal, signs herself out |
| marcus@recycleservers.io | demo | Purchaser | – | A purchaser as before release 1 |
| priya@recycleservers.io | demo | Purchaser | eBay | The eBay desk on a purchaser |
| elena@recycleservers.io | demo | eBay operator | – | eBay only; no phone pages |
| diego@recycleservers.io | demo | Accountant (custom: Accounting › Payments, Accounting › RMB Flow) | – | A custom role with two view-only tabs |
| yuki@recycleservers.io | demo | Warehouse viewer (custom: Inventory › Stock, Transfers) | – | A custom role; also used to visit every view-only tab |
| lina@recycleservers.io | demo | Empty role (custom, no tabs) | – | Home only |
| omar@recycleservers.io | demo | Purchaser | Sell orders | A purchaser with one extra tab |

The demo data has none of these, so the script also adds one of each:
an after-sales case on SO-4003 (AS-1001 on a fresh seed), a transfer
(TO-1001), three RMB Flow entries, three bank payments, a website lead
(R4C-9001), a Facebook chat with a buyer called Jaden, and a PO of Alex's own
at Ready to Pay (PO-1370 on a fresh seed). Case I3 moves that PO to Done; to
run I3 again, start over from `pnpm db:reset`.

### 3. How to sign in for each case

- Use one private (incognito) window per user, or sign out between users.
  Several cases need two users at once: use two windows of different kinds,
  or two browser profiles.
- **Desktop** means a window about 1440×900. **Phone** means 390×844: in the
  browser's developer tools turn on device mode, pick a 390×844 size, then
  reload. The app picks its phone or desktop layout when the page loads.
- A **Manager** is asked at sign-in how to continue. Press
  **Continue as Manager** unless the case says otherwise.
- A **purchaser** on the desktop gets a short guided tour the first time.
  Press **Skip tour**.

### Known, not a fault

Don't file these. They are release-1 limits or quirks of the demo data:

- Settings ▸ Members lists **pending invites** for the demo users
  ("not yet signed in", Resend, Revoke). The demo seed leaves them.
- On a member's Access tab, the **built-in role cards keep their old
  descriptions** (Purchaser "Submits buy orders; sees own activity only. No
  cost/profit visibility."), even after the role's tabs are edited.
- **Payments has no phone page.** On the phone, Diego's tab bar has Home,
  RMB Flow and Profile only.
- A custom role holding Purchase orders gets **no links to PO pages** from
  other tabs; PO numbers show as plain text (for example "PO-1289#1" in
  Inventory).
- **Writing in a manager tab is manager-only.** A non-Manager given Sell
  orders, Payments, Inventory or any other "View only" tab can read it but
  not change it.
- **Monitors › Reddit and Monitors › Facebook answer 501 locally** (the
  tracker and the Facebook coordinator aren't configured). Only check that
  their menu entries appear.
- Every user sees a "3" next to "Needs you" on the phone Home: those are the
  demo notifications.

## A. Testing mode and turning limits on

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| A1 | Alex | Desktop | Sign in. On "Welcome back, Alex Chen" press **Continue as Manager**. Open Settings ▸ **Roles**. Click **Purchaser** in the role list, then **Manager**. | Blue banner: "Access limits are being tested. Nothing is refused yet." with **Turn on access limits**. **New role** is greyed out. Purchaser: every switch greyed, with "Turn on access limits to change what this role gives." Manager: all 20 switches on and greyed, with "Manager has every access, and that can't be changed. Only Manager can change members, roles and settings." Each tab shows **Can work** or **View only**; eight also show **Shows costs and prices**. ![](access-control-release-1/roles-testing-mode.png) | |
| A2 | Alex | Desktop | Settings ▸ **Members**. On Marcus Wright's row press the edit button (pencil), then the **Access** tab. Turn on **eBay**. **Save**. Open Marcus again ▸ Access, turn **eBay** off, **Save**. | Note on the tab: "While access limits are being tested, the eBay desk is the only extra that can be given." Only the eBay switch can be moved. After the first save the list shows "Purchaser +1 extra"; Marcus's History shows "Extra given: eBay.". After the second, plain "Purchaser". ![](access-control-release-1/member-access-testing-ebay.png) | |
| A3 | Alex | Desktop | Settings ▸ Roles ▸ **Turn on access limits**. Read the dialog, press **Turn on access limits**. | Dialog says Managers keep every access, Purchasers and eBay operators keep exactly what they have today, "so nobody loses anything when you press this". Afterwards: "Access limits are on." with **Turn off access limits**, and **New role** can be pressed. ![](access-control-release-1/turn-on-confirm.png) | |
| A4 | – | Terminal | Run `pnpm db:seed:access` again. Back in Alex's window, reload Settings ▸ Roles. | The script prints "created role Accountant", "Warehouse viewer", "Empty role", and moves Diego, Yuki and Lina. The table matches *The test users* above. The role list shows Accountant 1, Empty role 1, Warehouse viewer 1. | |

## B. Menus and Home

Sign each user in fresh. Phone tab bars list the labelled tabs; Capture is the
camera button.

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| B1 | Alex | Desktop | Sign in, **Continue as Manager**. | Full sidebar: Home, Analysis, Actions, Submit order, Purchase orders, Clients, Leads, Market value, Inventory, Sell orders, After-sales, eBay, Transfers; Oversight: Activity, Accounting, Monitors; Settings. Home "Hi Alex" with Team numbers. | |
| B2 | Marcus | Desktop | Sign in, **Skip tour**. | Home, Analysis, Actions, Submit order, Purchase orders, Clients, Leads, Market value; Oversight: Monitors; Settings. Role "Purchaser" under his name. Home shows "Your numbers" and his open POs. Same as before release 1. | |
| B3 | Priya | Desktop | Sign in, **Skip tour**. | As Marcus, plus **eBay**. | |
| B4 | Omar | Desktop | Sign in, **Skip tour**. | As Marcus, plus **Sell orders**. | |
| B5 | Elena | Desktop | Sign in. | Lands on eBay. The sidebar has only eBay. | |
| B6 | Diego | Desktop | Sign in. | Home; Oversight: Accounting (with a count); Settings. Role "Accountant". Home: "Nothing on Home is tracked for your role. Your pages are in the menu." ![](access-control-release-1/desktop-home-diego.png) | |
| B7 | Yuki | Desktop | Sign in. | Home, Inventory, Transfers, Settings. Role "Warehouse viewer". | |
| B8 | Lina | Desktop | Sign in. | Home and Settings only. Home: "Your role doesn't open any pages yet. Ask a manager for access." Role "Empty role". ![](access-control-release-1/desktop-home-lina.png) | |
| B9 | Alex | Phone | Sign in, **Continue as Manager**. | Tab bar: Home, Orders, Capture, Profile. | |
| B10 | Marcus, Priya, Omar | Phone | Sign in each. | Tab bar: Home, Orders, Capture, Market, Profile. Home shows their own POs. | |
| B11 | Elena | Phone | Sign in. | "eBay is on desktop. The eBay page has no phone version…" with Sign out. ![](access-control-release-1/phone-home-elena.png) | |
| B12 | Diego | Phone | Sign in. | Tab bar: Home, RMB Flow, Profile (no Payments: no phone page). ![](access-control-release-1/phone-home-diego.png) | |
| B13 | Yuki | Phone | Sign in. | Tab bar: Home, Inventory, Profile. | |
| B14 | Lina | Phone | Sign in. | Tab bar: Home, Profile. Home: "Your role doesn't open any pages yet. Ask a manager for access." | |

## C. Addresses a user doesn't hold

Type the address into the bar after signing in (keep the `#`).

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| C1 | Diego | Desktop | Open `http://localhost:5173/#/sell-orders`. | The address changes to `#/` and Home shows. No error dialog. | |
| C2 | Marcus | Desktop | Open `#/payments`. | Home. No error dialog. | |
| C3 | Yuki | Desktop | Open `#/accounting`. | Home. No error dialog. | |
| C4 | Lina | Desktop | Open a record: `#/sell-orders/SO-4001`. | Home. No error dialog. | |
| C5 | Omar | Desktop | Open another member's PO: `#/purchase-orders/PO-1300`. | The PO list, with "Something went wrong — You don't have access to this purchase order." and OK. This is how it worked before release 1. | |
| C6 | Diego | Phone | Open `#/analysis`. | Phone Home. | |
| C7 | Yuki | Phone | Open a record: `#/purchase-orders/PO-1300`. | Phone Home. | |
| C8 | Lina | Phone | Open `#/inventory`. | Phone Home. | |
| C9 | Marcus | Phone | Open `#/accounting`. | Phone Home. | |

## D. View-only tabs

First give Yuki every other view-only tab, so one user can visit them all.

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| D0 | Alex | Desktop | Settings ▸ Members ▸ Yuki's edit button ▸ **Access**. Turn on Leads › Website, Leads › Facebook, Inventory › Data, Sell orders, After-sales, Activity, Accounting › Payments, Accounting › RMB Flow, Monitors › Reddit, Monitors › WeChat. **Save**. | Inventory › Stock and Transfers show **From role** and can't be moved. After saving, Yuki's row says "Warehouse viewer +10 extra". | |

Then sign in as **Yuki** on the desktop. On every page below check: the note
"View only. Ask a manager to make changes." shows once under the title, and
no button changes anything (left: filters, search, tabs, Export, Download,
Print manifest, Copy link, Share order, Back, Close). No error dialog.

| # | Who | View | Page and steps | Expected besides the note | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| D1 | Yuki | Desktop | Leads ▸ Website. Open R4C-9001 (Dana Ruiz). | Lead and its message shown. No Reply, Convert, Save customer or Open PO. | |
| D2 | Yuki | Desktop | Leads ▸ Facebook. Open the chat with Jaden. Then open `#/leads/facebook/settings`. | No message box, no Settings tab. The settings address lands on Chats. | |
| D3 | Yuki | Desktop | Inventory ▸ Stock. Click a part row to see its lots. | Lots listed with no cost or sell price; Transfer is there, and no Send to eBay, Share or sell-order buttons. PO numbers are plain text. (Costs and Transfer changed in v1.527.0.) | |
| D4 | Yuki | Desktop | Activity. Click the row "HGS-16000-390 Moved" (the sample transfer) ▸ **Open record**. | The lot opens read only: Details, Pricing & quantity, Activity log, Back. No Apply, Request transfer or danger zone. | |
| D5 | Yuki | Desktop | Inventory ▸ Data. | Figures and filters only. | |
| D6 | Yuki | Desktop | Sell orders. Open SO-4005. Then open `#/sell-orders/SO-4001/edit`. | List: Export, the status filters, Share order. SO-4005: Back to sell orders, Download, By warehouse / By PO / Combined; sign-off shown but nothing to press. The edit address lands on SO-4001 itself. ![](access-control-release-1/view-only-sell-order.png) | |
| D7 | Yuki | Desktop | After-sales. Open AS-1001. Then open `#/after-sales/new`. | The case is shown as facts (issue, resolution, amount, RMB Flow). `/after-sales/new` lands on the After-sales list. | |
| D8 | Yuki | Desktop | Transfers. | TO-1001 shown with Print manifest, Export CSV and Confirm received; no Discard or Re-open. (Confirm received since v1.527.0.) | |
| D9 | Yuki | Desktop | Activity. | Area filters only for areas Yuki holds. | |
| D10 | Yuki | Desktop | Accounting ▸ Payments. Click a payment row. | **Ignore rules** opens read only. The drawer has Copy link and Close only; no Sync, no linking. ![](access-control-release-1/view-only-payments.png) | |
| D11 | Yuki | Desktop | Accounting ▸ RMB Flow. Open an entry. Then open `#/accounting/review`. | No Record, Review mode, Edit or Void. The review address lands on RMB Flow. | |
| D12 | Yuki | Desktop | Monitors ▸ WeChat. | The note; no Run now or re-run button. | |
| D13 | Yuki | Desktop | Monitors ▸ Reddit. | Only check that the menu entry and the note appear; the page's data answers 501 locally. | |
| D14 | Diego | Phone | Tap **RMB Flow**. | The note under the title; period and manager filters only, no Record button. ![](access-control-release-1/phone-view-only-rmb.png) | |
| D15 | Yuki | Phone | Tap **Inventory**. | The note; category filters and Show sold only. | |
| D16 | Alex | Desktop | Settings ▸ Members ▸ Yuki ▸ **Access**. Turn the ten extras off. **Save**. Reopen Yuki ▸ Access and read History. | Row back to "Warehouse viewer". History: "Extra taken away: Leads › Website, …" above "Extra given: …". ![](access-control-release-1/member-access-history.png) | |

## E. The Roles screen

All as **Alex** on the desktop, Settings ▸ Roles, limits on.

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| E1 | Alex | Desktop | **New role**. Name: `Bookkeeper`. **Create**. | "A new role starts with nothing. Choose its tabs after creating it." Bookkeeper appears in the list with 0, every switch off. | |
| E2 | Alex | Desktop | Turn on **Accounting › Payments**. **Save**. Confirm with **Save**. | Dialog "Save Bookkeeper?" — "No member holds this role yet." — "It will give: Accounting › Payments." Then "Role saved". ![](access-control-release-1/role-save-confirm-nobody.png) | |
| E3 | Alex | Desktop | Change the name box to `Books`. **Save**, then **Save**. | Dialog "Save Books?" with "Renamed from Bookkeeper to Books." History under the tabs, newest first: "Renamed from Bookkeeper to Books.", "Gave Accounting › Payments.", "Created with nothing.", each by Alex Chen. ![](access-control-release-1/role-history.png) | |
| E4 | Alex | Desktop | With Books open, **Delete role** under the tabs, then **Delete role** in the dialog. | "Delete Books? This can't be undone. Its history is kept." Books leaves the list. | |
| E5 | Alex | Desktop | Open **Accountant**. Turn **Sell orders** on and **Accounting › RMB Flow** off. **Save**. Read the dialog. **Cancel**. | "Save Accountant?" — "Diego Ramos holds this role." — "They gain: Sell orders." — "They lose: Accounting › RMB Flow." — and that a lost tab closes at their next click and their connectors stop. Nothing is saved. ![](access-control-release-1/role-save-confirm-members.png) | |
| E6 | Alex | Desktop | With the edits from E5 still on screen, click **Empty role** in the list. Press **Discard**. | "Discard your changes to Accountant?" with Keep editing and Discard. After Discard, Empty role opens; Accountant still gives Payments and RMB Flow. | |
| E7 | Alex | Desktop | Open **Accountant**. **Delete role** under the tabs, then **Delete role** in the dialog. | The dialog keeps its title and adds "Accountant still has members, archived ones included. Move them to another role first." Only **Close** is left. Accountant stays. ![](access-control-release-1/role-delete-in-use.png) | |
| E8 | Alex | Desktop | Open **Purchaser**, then **eBay**. | Built-in roles: their switches can be moved now, there is no Delete role button, and "Built-in roles can't be deleted." shows. | |
| E9 | Alex | Desktop | Open **Manager**. | All 20 switches on and greyed out, with the locked note. ![](access-control-release-1/roles-manager-locked.png) | |
| E10 | Alex | Desktop | Switch to Chinese: the gear at the bottom right (Tweaks) ▸ Language ▸ **中文** (or Settings ▸ General ▸ 简体中文). Settings ▸ **角色**. Open the **eBay** role. Click at the end of the name box, type a letter, delete it. Then open 采购员 (Purchaser), move one switch, press 保存, read the title, **取消** (Cancel), move the switch back. Switch back to English. | The role list reads 经理, 采购员, eBay, then the custom roles by their own names. The eBay name box holds "eBay operator" (the stored name), and 保存 stays greyed after typing and deleting. The confirm title reads "保存 采购员？". Back in English the roles are still named Manager, Purchaser, eBay operator: nothing was renamed. ![](access-control-release-1/roles-zh.png) | |

## F. A member's Access tab

All as **Alex** on the desktop, Settings ▸ Members ▸ a row's edit button ▸
**Access**.

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| F1 | Alex | Desktop | Open Omar ▸ Access. Pick the **Accountant** card. Read the warning. **Cancel**. | "Changing the role clears Omar Haddad's extra access: Sell orders. Turn back on any they should keep before saving." The grid shows Accountant's two tabs as From role. Nothing saved: Omar is still "Purchaser +1 extra". ![](access-control-release-1/member-role-change-warning.png) | |
| F2 | Alex | Desktop | Look at the member list. | Omar "Purchaser +1 extra", Priya "Purchaser +1 extra", Diego "Accountant", Yuki "Warehouse viewer", Lina "Empty role". Filters at the top: All, Manager, Purchaser, eBay, then the custom roles held by someone. ![](access-control-release-1/members-list.png) | |
| F3 | Alex | Desktop | Open **Alex** (yourself) ▸ Access. Then pick **Purchaser**. **Cancel**. | Under Extra access: "A Manager already has every access." After picking Purchaser: "You are moving yourself off Manager. You will no longer manage access, so extras can't be given in this save; another manager can add them afterwards." and no switch can be moved. | |
| F4 | Alex | Desktop | Open Priya ▸ Access. | The eBay switch is on without From role (an extra); the seven Purchaser tabs are From role. History shows the change by "System" (the script). | |

## G. Changes reaching someone who has the app open

Two windows: Alex in one, the member in the other. Wait about ten seconds
between Alex's save and the member's next step.

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| G1 | Marcus + Alex | Desktop | Marcus opens **Market value**. Alex: Settings ▸ Roles ▸ Purchaser, turn **Market value** off, **Save**, read the dialog, **Save**. Marcus clicks the **SSD** filter. | Alex's dialog names Ingrid Berg, Marcus Wright, Omar Haddad and Priya Shah and "They lose: Market value." Marcus lands on Home; Market value has left his menu. No error dialog, no sign-out. ![](access-control-release-1/tab-taken-away.png) | |
| G2 | Alex | Desktop | Turn **Market value** back on for Purchaser and save. | "They gain: Market value." | |
| G3 | Marcus + Alex | Desktop | Alex gives Marcus the extra **Accounting › Payments** (Members ▸ Marcus ▸ Access, Save). Marcus reloads, opens his PO-1299 and types `12` in **Other fees** without saving. Alex turns the Payments extra off again and saves. Marcus clicks elsewhere on his screen and back into the window. | Marcus stays on PO-1299 with 12 still typed. No error dialog, no sign-out. (Accounting may stay in his menu until he clicks it: a removal waits for the next click that needs it.) Marcus then clicks **Accounting**: the app asks "Discard unsaved changes?"; he presses **Discard changes**, lands on Home, and Accounting has left the menu. No error dialog. | |
| G4 | Marcus + Alex | Desktop | Marcus reloads the page. Alex gives Marcus the extra **Sell orders** and saves. Wait ten seconds. Marcus switches to another window and back. | **Sell orders** appears in Marcus's menu without a reload. ![](access-control-release-1/tab-added.png) | |
| G5 | Alex | Desktop | Turn Marcus's Sell orders extra off and save. | Marcus's row is plain "Purchaser" again. | |

If an added tab doesn't appear in G4, check that nothing was taken away from
that member since their last reload. When a change both adds and takes away,
the additions wait for the next click that needs a removed tab, or a reload.
That is the intended behaviour, not a fault.

## H. Sign out everywhere

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| H1 | Diego + Alex | Desktop | Diego signs in and opens Accounting ▸ Payments. Alex: Members ▸ Diego ▸ **Security** ▸ **Sign out everywhere**, read the dialog, **Sign out everywhere**. Diego clicks **RMB Flow**. | Security tab text: "Ends every sign-in on every device, and every connector they approved." Dialog "Sign Diego Ramos out everywhere?" says their password still works. Alex sees "Signed out of N sessions" ("Signed out of 1 session" when N is 1), where N is the number of Diego's sign-ins still alive: every earlier case where Diego signed in (B6, B12, C1, C6, D14, K3) left one, because closing a window doesn't end a sign-in. N is at least 1. Diego's window shows the sign-in form. Diego can sign in again with `demo`. ![](access-control-release-1/sign-out-everywhere-confirm.png) | |
| H2 | Sofia | Desktop | Sign in, **Continue as Manager**. Settings ▸ Members ▸ Sofia (yourself) ▸ **Security** ▸ **Sign out everywhere**, then **Sign out everywhere**. | Dialog "Sign yourself out everywhere?" with "this one included" and "Your password still works". Her window shows the sign-in form. | |

## I. Preview as any role

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| I1 | Alex | Desktop | In a fresh window, while signed out, open `http://localhost:5173/#/sell-orders/SO-4001`. Sign in. Read the buttons, then **Continue as Manager**. | The choices are Continue as Manager, Purchaser, eBay, Accountant, Empty role, Warehouse viewer, with "Your account stays a Manager. Another role only narrows what you see; anything you save is still saved as you." After Manager, SO-4001 opens: the link was kept. | |
| I2 | Alex | Desktop | Gear at the bottom right (Tweaks) ▸ **Role** ▸ **Accountant**. Then open `#/sell-orders`. | The page reloads with the banner "Previewing as Accountant. You see what this role sees; anything you save is still saved as you." and **Leave preview**. Sidebar: Home, Accounting, Settings; the role under the name reads Accountant. `#/sell-orders` lands on Home. ![](access-control-release-1/preview-banner-desktop.png) | |
| I3 | Alex | Desktop | **Leave preview**. Tweaks ▸ Role ▸ **Purchaser**. Open Alex's own PO from the script (`#/purchase-orders/PO-1370` on a fresh seed). It opens on the **Commission** tab, as every PO at Ready to Pay does. In the **Order status** section, in the box headed **Next step**, press the green **Mark as Done**. In the dialog press **Confirm**. | The full sidebar returns after leaving. In the Purchaser preview the PO opens at Ready to Pay. **Mark as Done** opens the dialog "Mark order as Done", which says "Commission payments aren't shown in this preview, so one may already be recorded. Leave the preview to check or add one." After Confirm the PO is Done (the stepper's last step is reached, no more Mark as Done) and no error shows: the write was Alex's own. If **Mark as Done** goes straight to Done with no dialog, a commission payment or screenshot is already on file. That is how it works for a Manager too, not a fault. ![](access-control-release-1/preview-mark-done.png) | |
| I4 | Alex | Desktop | **Leave preview**. | Full Manager sidebar, no banner. | |
| I5 | Alex | Phone | Sign in, **Continue as Manager**. **Profile** ▸ **Role** ▸ **Accountant**. Then **Leave preview**. | The banner "Previewing as Accountant." with Leave preview sits above the page; the tab bar is Home, RMB Flow, Profile. After leaving: Home, Orders, Capture, Profile. ![](access-control-release-1/preview-banner-phone.png) | |

## J. Refusals

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| J1 | Alex | Desktop | Settings ▸ Roles ▸ **Turn off access limits**, then **Turn off access limits**. | The dialog adds "Access limits can't be turned off while they are in use: a member holds a custom role or an extra, or Purchaser or eBay operator has been changed. Undo those first, archived members included." Only Close is left. Limits stay on. ![](access-control-release-1/turn-off-in-use.png) | |
| J2 | Alex | Desktop | Deleting a role in use: see E7. | As E7. | |
| J3 | Alex | Desktop | Members ▸ Sofia ▸ Access ▸ **Purchaser** ▸ **Save**. Then Members ▸ Alex (yourself) ▸ Access ▸ **Purchaser** ▸ **Save**. | Sofia's save works (one Manager left). Alex's is refused in red at the top of the tab: "This would leave no active Manager. Make someone else a Manager first." Alex stays Manager. ![](access-control-release-1/last-manager-refused.png) | |
| J4 | Alex | Desktop | **Cancel**. Members ▸ Sofia ▸ Access ▸ **Manager** ▸ **Save**. | Sofia is Manager again. (Or run `pnpm db:seed:access`.) | |

## K. Connectors

Don't connect a real client; only look at the page.

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| K1 | Marcus | Desktop | Settings. | Only **Account** and **Connectors** in the Settings menu. | |
| K2 | Marcus | Desktop | Settings ▸ **Connectors**. | MCP server URL with Copy and the setup steps. "MCP tools available to you": "Read market prices (market:read) 2 tools". | |
| K3 | Diego | Desktop | Settings ▸ **Connectors**. | Same page, with no tools list. Step 4 reads "Approve the requested access. Your role gives a connector nothing to read yet." and the note under the steps "A connector can read market prices only for a role that holds Market value. Ask a manager if you need it.": Diego doesn't hold Market value, so a connector would get nothing. Lina sees the same. ![](access-control-release-1/connectors-non-manager.png) | |
| K4 | Alex | Desktop | Settings ▸ **Connectors**. | The Manager view: "Approve the requested access (read, or read + write)…", the service-client note, and "MCP tools available to you" listing every permission group (market, sell orders, WeChat, finance, purchase orders, inventory, CRM, leads, ops, read-only SQL). | |

## L. Not expected to work yet

Check these behave as described, so nobody files them:

| # | Who | View | Steps | Expected | Pass/Fail |
| --- | --- | --- | --- | --- | --- |
| L1 | Omar | Desktop | Sell orders ▸ open SO-4005. | Read only, with the note. No edit, pack, sign-off or close. | |
| L2 | Alex, then Yuki | Desktop | Alex gives Yuki the extra **Purchase orders** (as in D0). Yuki signs in again (Skip tour if asked), opens Inventory ▸ Stock and clicks the HGS-16000-390 row. Alex then removes the extra. | Yuki's menu gains Submit order and Purchase orders. In "LOTS IN HGST 16TB" the PO number "PO-1289#1" is plain text, not a link. | |
| L3 | Diego | Phone | Look for Payments. | Not in the tab bar; Payments has no phone page. | |

## When you are done

Run `pnpm db:seed:access` to put the test users and custom roles back (what
it does not restore is listed under *The test users*). To start completely
over, `pnpm db:reset`, then the script once, then case A3, then the script
again.
