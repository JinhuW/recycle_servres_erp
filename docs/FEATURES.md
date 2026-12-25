# What the ERP does today

`CHANGELOG.md` says when things changed. This says what exists **now**, by
area, with the version each behaviour arrived in so you can read the entry
that introduced it.

Written for whoever — human or agent — has to change this system without
having watched it get built. It describes behaviour, not implementation:
`AGENTS.md` (root, plus one per area) covers conventions and tripwires, and the route files are the
source of truth for endpoints.

Keep it current: when a change adds, removes or reshapes user-visible
behaviour, edit the bullet here in the same PR and cite the new version.

## Words this file and the app use (v1.236.0)

- **Product** — a numbered row on a purchase order: one part bought, in one
  condition, at one cost. On a sell order, a product is what the packer
  labels: its lots share one `#`.
- **Product `#`** — a product's id on its order. Given when the product is put
  on the order, never changed or reused (POs since v1.234.0, sell orders since
  v1.235.0). "N products" counts `#`s.
- **Lot** — one inventory row: a PO product's units in one warehouse. A
  partial transfer splits a product into two lots under its one `#`. A sell
  order's rows are lots.
- Inventory's grouped view keeps **Product** for the same goods across POs —
  a part number with its lots under it.
- Not renamed: **Item type** (the Other category's attribute), **Extra item**
  (goods in the box that are not on the PO), physical **units** (件), and
  "line" where it means a line of text (serial numbers, address line 2).
- Code and the API keep their names: `order_lines`, `sell_order_lines`,
  `lines`, `addLines`, `lineCount`, `sourceLineNo`, the `line_*` event kinds.
  Chinese uses 产品 for a product and 批次 for a lot.

---

## Roles and access

**Roles are editable sets of tabs** (v1.522.0, RS-723). Every member has one
role; a role is a named set of the 21 accesses (20 tabs, and one part of a tab), and a member can also hold
**extras**, tabs given to them alone. The full description, with screenshots,
is [access-control.md](access-control.md); the browser test guide is
[qa/access-control-release-1.md](qa/access-control-release-1.md). The
unauthenticated vendor bid portal was removed in v1.191.0; no bid had ever
been placed through it.

- **Built-in roles** are Manager, Purchaser and eBay operator (the eBay role
  came in v1.476.0). They can't be deleted, and Manager's set is locked to
  every access. Purchaser and eBay start with exactly what they reached
  before v1.522.0. A manager makes more roles on **Settings ▸ Roles**; a new
  role starts with nothing, and a role someone holds (archived members
  included) can't be deleted. Saving a role first names the members it
  affects and what they gain and lose.
- **What a tab gives a non-Manager.** Seven tabs give the tab as purchasers
  have it (Analysis, Actions, Purchase orders, Clients, Leads ▸ Reddit, Market
  value, Monitors ▸ Facebook, which sits under Leads as Facebook accounts for
  anyone without fleet control) and eBay gives the operator's desk. Transfers
  gives creating and receiving one (v1.529.0); discarding and re-opening stay
  a Manager's. The other eleven give it **view only** in this release, costs
  included except on Inventory ▸ Stock: the page says
  "View only. Ask a manager to make changes." and its write buttons are gone.
  Managing roles and members, the other workspace settings and Facebook
  fleet control are not switches: only the built-in Manager role has them.
- **Costs and prices, under Inventory ▸ Stock** (v1.529.0, RS-737), is an
  access of its own. Stock without it shows every lot with no unit cost, sell
  price, profit or margin anywhere: list, item page, history, Activity, Excel
  export and phone. The API leaves the keys out, ignores a sort by cost or
  sell price and refuses the market price lookup. It counts for nothing
  without Stock. A warehouse role is Stock, without Costs and prices, plus
  Transfers. A purchaser's view of their own lots is unchanged: sell price yes,
  cost no.
- **Extras** are given on Settings ▸ Members ▸ edit ▸ **Access**; the list
  shows "+N extra". Changing a member's role clears their extras, and the
  Access tab says so before saving. A manager can't be given extras.
- **The eBay operator** sees only the eBay page: its sidebar has one item,
  every other address lands on `/ebay`, and on the phone it gets a "use a
  computer" screen. It gets no MCP scopes. Listing data never carries cost,
  supplier, purchaser or PO money.
- **A purchaser with the eBay desk** (v1.509.0, RS-686) now holds the **eBay**
  extra (the old "+ eBay" switch): every purchaser page plus the eBay page,
  with the operator's rights there. Send to eBay, cancelling, ending without
  eBay and the eBay connection stay manager-only. It is the only extra that
  can be given while access limits are being tested.
- **The API enforces each tab** (v1.522.0). One gate in `authMiddleware` maps
  every API path to the accesses that open it, reading the member's role and
  extras on every request, so a change counts from their next call. A member
  with the app open loses a removed tab at their next click that needs it
  (the app re-reads their access and moves them to Home, no error dialog) and
  sees an added one when they come back to the window. **It ships in testing
  mode**: the gate logs `access gate would refuse` and lets the call through,
  and custom roles or extras other than the eBay desk can't be saved. A
  manager turns refusing on with **Turn on access limits** on Settings ▸
  Roles, planned after seven days of clean logs; limits can be turned off
  again only while nothing custom is in use.
- **Menus follow access.** The desktop sidebar and the phone tab bar show only
  the tabs held, an address or record link to a tab not held lands on Home,
  and Home shows only the parts of held tabs ("Your role doesn't open any
  pages yet." with none). The role's own name shows in the sidebar, the top
  bar and Settings ▸ Account.
- **Preview as any role** (v1.522.0, replacing preview as purchaser). At
  sign-in a manager picks Manager or any other role; later, the menu under
  their name at the foot of the sidebar ▸ Role on the desktop (the floating
  Tweaks gear until v1.534.0), Profile ▸ Role on the phone. A
  banner says "Previewing as <role>." with **Leave preview**. Reads follow the
  previewed role's tabs: the reads already converted to accesses (sell orders,
  activity, payments and the rest) answer only what the role reads even while
  limits only log, and once limits are on every other read outside the role
  is refused too. Writes are still the manager's own, so a PO moved to Done
  in a preview is really Done.
  Inside a preview the role lists offer Manager, the built-in roles and the
  current one. Connectors never carry a preview.
- **Sign out everywhere** (v1.522.0): Settings ▸ Members ▸ edit ▸
  **Security**. It ends every browser and phone sign-in of that member and
  every connector they approved; their password still works. A manager can
  do it to themself.
- **History.** Every role created, renamed, edited or deleted, member moved,
  extra given or taken and sign-out everywhere is recorded with who and when,
  shown under the role on Settings ▸ Roles and on the member's Access tab.
- At least one active Manager always remains: demoting the last one is
  refused.
- **Connectors follow the same tabs.** A scope needs its tab; non-managers can
  approve only `market:read`, and only with Market value. Losing a tab ends
  the connectors that member approved. `erp:sql` needs the full Manager set.
- **Not covered yet: file links.** Receipts and attachments are public file
  addresses outside the API, so a link saved earlier keeps working after the
  tab is lost. Working (not just viewing) in manager tabs, sign-off duties and
  a costs switch inside the other tabs come in later releases; see access-control.md.

- **The API enforces every manager-only view, not just the UI.** A
  non-manager's JSON never carries a manager-only key — not even as `null`,
  since the name alone would advertise the feature. Whole-endpoint manager
  features (sell orders, customers, transfers, activity, members,
  bank and internal transactions, the RMB Flow (v1.310.0, named Accounting until v1.317.0), tracker,
  the WeChat market (v1.312.0), coordinator, connectors, FX rates, inventory export and analysis, a line's
  linked sell orders) answer 403. The
  Reddit leads (`/api/leads/reddit`, v1.392.0) are open to every role, but a
  purchaser reading a seller someone else holds gets only `claimed: true`:
  no holder, stage, follow-up, reply or history; import is manager-only. The
  Facebook account pool (`/api/facebook-pool`, v1.262.0) is the exception
  under Monitors: every role reads the rack and may take, return and report,
  while add, import, edit, retire and remove answer 403 to a purchaser;
  each account's sealed secrets — password, 2FA key, email password, session
  cookie and, from v1.307.0, the Facebook access token — are revealed only to a
  manager or the purchaser currently holding it, and from v1.392.1 a purchaser
  reads the rest of the rack's logins cut to what the page shows (the UID's
  first and last four digits, the email's first two letters and domain); shared reads are scoped to the
  caller's own rows and leave the manager-only fields out: the PO figures `finalSellPrice`, `finalSoldQty`, `realized` and
  `sellOrders` (v1.177.1), and the linked-payment total, the pending
  change-review, the leaderboard peers' money and email, the warehouse
  manager's contact, and the sell-order ids in an edit refusal and the
  archive log line (v1.177.2), the sell- and transfer-order ids and unit-cost
  values in a line's inventory history and the *Hide pending* filter (v1.392.1),
  and the bank-link count on a saved or handed-off
  PO (v1.177.3 — a purchaser who saves a matching PayPal id now sees a plain
  "Saved", not "its bank payment is now linked"). "Non-manager" is the
  *effective* role, so a manager previewing another role gets the purchaser
  shape (the eBay shape when previewing eBay) — including on the advance and
  warehouse write responses (v1.177.3). Since v1.522.0 the preview also
  reaches the access gate for reads: a previewing manager is judged by the
  previewed role's tabs, while writes still use their own. The inventory
  reads (`/api/inventory`, `/products`, `/:id`, `/events/*`, `/export`) scope
  rows by the Inventory ▸ Stock tab and strip money by Costs and prices
  (v1.529.0) rather than by the role: a
  member or preview without it sees only their own lots (before v1.522.0 a
  previewing manager kept the whole inventory).
- Auth is httpOnly cookies — a 60-minute `at` JWT plus a rotating `rt` refresh
  family (the access token was 15 minutes until v1.122.0, which made four out
  of five app loads open with a 401, a refresh and a retry before painting).
  No localStorage, no bearer tokens. Refresh-token reuse revokes the whole
  family. **Tabs refresh one at a time** (v1.200.0): the refresh runs under a
  `navigator.locks` lock, and a tab that sees another tab refreshed after its
  request began retries instead of presenting the rotated token. Two tabs
  waking together used to revoke each other's session.
- **Changing your password keeps you signed in** (v1.191.0) and signs out every
  other session. Until then it signed you out too, up to an hour later: the
  `rt` cookie is scoped to `/api/auth`, so `/api/me/password` never saw it and
  revoked every refresh family. The access token now names its family (`fid`).
- **A password change or reset ends every other session at once** (v1.193.0).
  `users.tokens_valid_after` is stamped, and any cookie access token or OAuth
  bearer token issued before it is refused (they used to keep working for up to
  60 and 15 minutes). The person changing their own password re-authenticates
  through one silent refresh.
- **Sign-in locks an email after 5 failures in 15 minutes, and a client IP
  after 30** (v1.195.0). Each attempt reserves its row before the password is
  checked, so parallel guesses can't all read "0 failures": 20 at once record
  at most 5. Refused attempts don't lengthen the lock. The per-IP lock counts
  across emails and only runs once the Worker's `X-Client-IP` is present.
  Password hashing runs at most 4 at a time; a caller that queues longer than
  5 seconds gets a 503 with `Retry-After`.
- Every mutating request carries `X-Requested-By: recycle-erp`; the CSRF guard
  drops it otherwise. Exempt: safe methods, `/api/health`, and `/api/public/*`
  (the website intake and quote forms and the Shippo webhook, none of which
  use cookies).
- Managers can reassign a PO's purchaser until it is Done (v1.84.0) and submit
  a PO on behalf of one (v1.82.0). The owner can be any active member,
  managers included — the picker lists purchasers first, then managers
  (v1.131.0).

## Getting started (purchasers)

- **A new purchaser gets a walkthrough on first sign-in** (v1.299.0), on both
  shells. Nine steps cover the home numbers, adding products (Submit order on
  desktop, the camera button on the phone), Mark as In Transit and what it
  asks for, the payment proof for Company card PayPal and Self-paid (Company
  card cash too, until v1.403.0), the manager review and the edit window
  until Ready to Pay, the
  commission formula with a worked example, and the buying tools. A step with
  a place in the app spotlights it: the sidebar item on desktop, the tab-bar
  item on the phone. The card switches between English and 中文 in place, and
  the last step opens Submit or the capture flow.
- **Who gets it automatically.** A purchaser (the real role, so never a
  manager previewing as one) whose preferences lack `onboarding.done`.
  Finishing or skipping sets it, server-side, so it doesn't reappear on
  another device. Migration 0186 set it for everyone who had already signed
  in, so only members who never had get it.
- **Replay.** The Guide button in the desktop top bar, for every role, and
  Profile › Getting started on the phone. The phone's install card stays
  hidden while the walkthrough is open.
- **Managers get their own tour** (v1.534.0). Guide opens seven
  steps for a manager (not one previewing another role): Home as the queue,
  reviewing a PO, paying and booking it, pricing and selling, Analysis, and
  where to replay it. It never opens by itself and ends with Done, not Start
  an order. A folded sidebar group carries its first child's spotlight.

## Purchase orders

The core object. A PO is a purchase from a vendor, built line by line, that
moves Draft → In Transit → Reviewing → Ready to Pay → Done ("submitted" is
the event written when it leaves Draft, not a stage). Sold
is not a stage but a flag beside one, set once every line has sold
(v1.246.0).

**PO lifecycle tightened** (v1.536.0, RS-742):

- **Ready to Pay asks when the box isn't counted.** Moving a Reviewing PO to
  Ready to Pay from the PO page (header or stage panel) or the phone reads the
  box check first. With fewer products ticked than the PO has, it asks
  *N of M counted — approve anyway?* (desktop also offers *Open Review mode*).
  The phone's Ready to Pay sheet shows a Box check row. Review mode's Approve
  still waits for every product.
- **Submit saves a Draft, and says so.** The desktop button reads *Save as
  Draft*; the toast on both shells reads *Saved as Draft PO-x*, and the app
  opens that PO, where *Mark as In Transit* is the next step. Opening Submit
  while one of your own Drafts has no products yet continues that Draft
  (with *Start a new PO* until a product is saved), so visits no longer leave
  empty Drafts behind. Only a Draft with nothing recorded on it is continued:
  one with notes, a payer, fees, a client or a transaction ID is left alone,
  and so is every Draft when filing for someone else (v1.543.1). Products
  saved to a resumed Draft stay on it: *Save as Draft* then skips the offer to
  add them to another Draft. A resumed Draft is never deleted by the merge
  picker.
- **Starred fields are the enforced ones.** One rule (`lib/lineRequirements`)
  drives the stars and the blockers on the desktop drawer and the phone form:
  SSD needs capacity, interface and part # (brand over 800GB; a Mixed lot's
  part # is made from its specs), HDD needs brand, capacity, interface, RPM
  and part #, Other needs type and part #. After a Confirm or Save that
  stops, each blank field is outlined on the form. A saved line nobody has
  edited isn't held to the rule.
- **Commission and reimbursement are shown apart.** The PO footer, Commission
  tab, Review mode and the phone show *‹name› · commission* and, on a
  self-paid PO, *‹name› · reimbursement*. Commission reads *—* until every
  product with units is priced and is never negative (profit is floored at 0,
  as the server books it).
- **Done says when commission is unpaid.** The Done dialog (opened only when
  no commission payment is on the PO) carries a warning saying so.
- **PO list:** Status sits next to Order ID; Submitter is hidden for
  purchasers; the stage rail's first chip reads *Open* while Done is hidden;
  dates stay on one line.
- **PO page header** shows the stage chip and, when the viewer can make it,
  the next-step button.
- **Review mode** keeps Approve in a sticky footer with products checked and
  the commission, and says *PO-x moved to Ready to Pay* before the box label
  prints.
- **A purchaser opening a Reviewing PO** sees it read-only with *Request
  change*; editing (which returns it to Draft) starts from that button.

**The PO list as a board** (v1.469.0, RS-597). A List / Board switch on
Purchase orders (remembered per user) shows the same POs as cards in one
column per stage, with the list's category, search, warehouse, payment, Show
Done and Show Archived filters still applied. Each card shows the PO, its
client, cost, products, carrier, purchaser, open Actions cards, and how long
it has sat in its stage, tinted as on Home. Columns run oldest in stage
first. Dropping a card on the next stage starts the same step the PO page
uses, so nothing is skipped: Draft → In Transit opens the PO with the
hand-off form up; In Transit → Reviewing moves it from the board (after the
take-over question when another manager holds it); Reviewing → Ready to Pay
opens the box check; Ready to Pay → Done opens the PO with the commission
evidence step. Done is always there to drop on, though its cards show only
with Show Done. Back moves and jumps are refused; they stay on the PO page.
A purchaser can drag only their own Draft.

- **Every product on a PO has a `#` that never changes** (v1.234.0). It is
  given when the product is put on the PO — a new PO numbers its products
  1..n in the order they came, and each one added later takes the PO's next
  `#` — and stored (`order_lines.product_no`), not worked out from the list.
  - **Removing a product leaves a gap.** `#1, #2, #3` with #2 removed reads
    `#1, #3`, and the next product added is #4: a `#` is never handed to
    another product, not even on a Draft.
  - **A partial transfer keeps its `#`.** The units moved to another warehouse
    become a second row with the source's `#`, so the PO page shows `#3`
    twice, each with its warehouse, right after each other. Discarding the
    transfer folds it back and leaves no gap, unless a sell order names the
    moved units; then they return to their warehouse as a row of their own
    (v1.473.1). The second row keeps the
    source's Chip # too (v1.237.1).
  - **"N products" counts `#`s**, so the PO list, the page head and the
    category groups count a transferred product once.
  - A product not saved yet reads *new 1*, *new 2*… (in list order) where its
    `#` would be, and messages name it the same way with what it is ("New
    product 2 (M393A4K40DB3-CWE)", v1.236.0) until the save gives it a `#`.
    Saved products are named by `#` — "#5 is missing: Generation", "This
    Part # is already on #2, #7" — never by their place in the list. A
    transfer's two rows of one product are not flagged as a duplicate part #.
    When Submit or Save finds a repeated part #, its dialog has an **Open #2
    to update quantity** button per part (v1.446.0, RS-570). It closes the
    dialog without saving and opens that part's first product with Qty
    selected, so the repeat's units can be added there and the copy removed.
    The server names a product not saved yet the same way when it can: a new
    PO arrives with every row in list order ("new product 2
    (M471A2K43DB1-CWE): Laptop doesn't fit RDIMM"). A product added to a PO
    may arrive alone, so it is named by what it is ("new product
    (SSDSC2KB960G8): …", v1.236.0).
  - The `#` is the same on the PO page, the phone's Products screen, Review
    mode, the PO workbook (a leading `#` column on every
    sheet, v1.234.0), each sell order's "From PO-1432 #3", Inventory and the
    sellable picker. Products that existed before v1.234.0 kept the number
    they showed.
  - Transfer refusals name the product the same way ("PO-1432 #3 only has 5
    units"), as does a sell order a lot can't go on.
  - **Everything says "product"** (v1.236.0) where it used to say line, line
    item or item: the PO and sell-order pages, the phone screens, Review and
    Pack mode, the activity log, error messages, and the PO workbook. Its
    sheet is *Products*, its cost column *Cost total* and its payment row
    *Subtotal (product costs)*. Chinese says 产品 throughout. See the word list
    at the top of this file.
- **One PO can hold several categories** (v1.54.0), with its lines grouped by
  category and a per-category cost breakdown (v1.55.0).
- **A new PO starts at a 50% commission rate** (v1.166.0). The column
  defaults to `0.5`, so a PO made anywhere — desktop form, phone capture, a
  package turned into a PO — carries 50% until a manager changes it. POs
  that existed with no rate keep NULL (read as 0%), and a manager clearing
  the rate still lands on NULL.
- **On the phone a PO is two screens** (v1.154.0). The Orders list no longer
  unfolds a row in place: tapping the card (marked with a pencil, or an eye
  once the PO is Ready to Pay, Done or archived) opens
  `/purchase-orders/:id` — the order itself: the id as the title with the
  stage under it, the stepper, on a Draft a *Before you submit* list of what
  still blocks the hand-off (products and their cost, then whichever of
  paid-by / method / transaction ID / cash or chat screenshot the hand-off
  sheet would ask for, from the same rule, each row a link), a *Products · n*
  row, shipping, the cost card, warehouse, the **payment fields folded behind
  a header that reads back the answer**, notes, attachments and the activity
  log. The *Products* row opens `/purchase-orders/:id/products`: the line
  cards — each leading with the line's first photo beside its number, the
  rest in a strip under the chips (v1.170.1) — the add-category dock and
  the goods total; the line form opens from there and returns there —
  at the bottom after adding a line, on the line after editing one, and at
  the top when opened by link; a round button above the dock jumps to the
  bottom or back to the top once the list outgrows the screen (v1.202.0). A
  line removed on one screen is already gone on
  the other, unsaved fields survive the round trip, and the "back to Draft"
  warning is asked once per visit. The capture flow's **Review screen is
  the product list and nothing else** (v1.169.0): header, the line cards or
  the empty state, and the RAM / SSD / HDD / Other targets docked above
  Cancel / Submit so they stay put as the list grows — no cost card, no
  folds (v1.166.0's kind-of-item sheet came and went). Submit sends the
  lines only and opens the PO's own page, not the Orders list (v1.166.0),
  whose folds own warehouse, payment, notes and fees. Desktop
  keeps its single edit page; a
  products link opened there lands on the PO.
- **The desktop PO page is built around its status, with one home per fact**
  (v1.160.0). The page head and the items card with its cost-breakdown tape
  are unchanged. Under them, *Order status* is its own card: the stepper, and
  beneath it a **stage panel** whose body follows the stage — a Draft shows
  the *Before you submit* list (each unmet row a link to the section that
  fixes it, each met row reading back its answer) beside the one next step;
  In Transit shows the **linked package's Shippo state** — status chip,
  carrier · tracking number, the journey, the arrival date, when the carrier
  last reported — with a **Refresh** button that asks the carrier now (the
  message when tracking is not switched on appears inline), or *Collected by
  ‹name›* for a local pickup; Reviewing, Ready to Pay and Done show what the
  stage is about and the next move. **Every finished step is clickable**: it
  shows what that stage recorded — who submitted and how it was handed off,
  the final journey, who moved it on and when, the Done note and files — read
  from the activity log, read-only, with *Back to ‹current›*; a manager also
  gets *Move back to ‹stage›* there when the order allows it. The next step is
  the only forward click; a stage beyond it stays locked. **A move is written
  on the click** (v1.227.1): *Mark as ‹stage›*, the stepper's next step, *Move
  back* and the Done dialog's Confirm save the move right away, along with any
  other unsaved edits on the page. A move that is cancelled or refused leaves
  the page on the stage the order is at. After a stage move the page **stays
  put** on the new stage's panel instead of returning to the list. Below the
  status card, **five tabs**: *Delivery* (source, receiving warehouse, shipping
  label or local pickup, tracking number with the carrier recognised from its
  shape, or who collected it, plus a one-line live tracking state — laid out
  one fact per row since v1.172.1: source, then warehouse, then the delivery
  switch beside what that choice needs, a hairline between them), *Cost
  Payment* (paid by — the Business Account, or the person who paid, since
  v1.317.0 — method, transaction ID, proof files, the manager's
  bank-payments ledger and the Accounting card — named *Payment* until
  v1.163.0, when the second payment below got a home), *Commission* (purchaser, rate, and what the
  purchaser earns — the maths that used to sit in an aside titled "Payment
  detail" — and **Commission payment**, v1.345.0).
  Managers choose **RMB Flow** or **Business Account**. **RMB Flow** offers
  **Create payment** and its recorded commission payments (v1.345.1, RS-397), without
  transaction search. A short hint explains that the PO is already linked;
  the primary action has a larger phone touch target. Create opens the payment form with this PO's commission
  selected, including its order/AI amount sources. Saving refreshes the ledger
  and payer. **Business Account** searches unlinked, settled outgoing USD
  Mercury/PayPal transactions and confirms a selected transaction to link it
  as the commission. Transfers, ignored rows and internal transactions are
  excluded; a bank row already linked is refused if a search result becomes
  stale. The payer follows the RMB entry's manager or the Business Account.
  A live bank commission must be unlinked in Payments before a paid-out RMB
  commission can be created. Linking the Business Account voids existing
  paid-out RMB commission entries under the book's existing rules.
  **Once a commission payment stands, its card replaces the switch and search**
  (v1.519.0, RS-720): where it was paid from, the party, amount, date, status
  and PAY number, with **Open payment** (a bank payment's on desktop only).
  **Add another payment** reopens the search for a commission paid in parts. A
  pending payment counts; a failed or reversed one stays listed and the search
  returns. Two or more show their net. Existing commission screenshots remain readable; the old payer
  select and upload box have been replaced by these two source options on
  both shells. Purchasers see the payer and legacy screenshots read-only.
  **Ready to Pay → Done recognizes linked payments** (v1.345.0): a live
  paid-out RMB commission or settled outgoing bank commission skips the
  screenshot prompt, as an existing screenshot already did. With neither,
  the Done dialog still offers its legacy screenshot upload and optional note;
  it remains a prompt, and Confirm works without a screenshot. A legacy
  screenshot upload can record its uploader as payer when nobody is on file,
  or offer a confirmed change to the uploader when someone else is recorded
  (v1.302.0). Commission payer changes are recorded in Activity.
  **Creating the commission payment asks to finish the PO** (v1.513.0,
  RS-706): at Ready to Pay, a new paid-out RMB commission entry or a linked
  Business Account commission opens *Move PO-x to Done?*. Move to Done runs
  the normal Done step; Not now leaves the PO at Ready to Pay. Edits to an
  existing entry don't ask. Both shells.
  *Notes & files* (notes and Submission receipts; proof of payment is not
  repeated here), *Activity*. No fact has an input in two places any more: the
  warehouse, purchaser, rate and paid-by that appeared in *Order details*,
  the hand-off dialog **and** the aside each live under one tab. Tabs carry an
  **amber dot** while a Draft still needs something under them and a **blue
  dot** for unsaved edits; the open tab rides in the URL
  (`#/purchase-orders/PO-1?tab=payment`) so a link lands on it, and the
  stage suggests one otherwise — Delivery while In Transit, Commission at
  Ready to Pay — until the user picks another (v1.161.1). A sticky
  footer holds the total cost, what the purchaser earns, *Unsaved edits: …*,
  Discard and Save. Save greys out while nothing is unsaved, including right
  after the checkpoint moves the PO, and its tooltip says why. With unsaved
  edits it stays clickable even when something blocks the save, and the
  click lists what to fix (v1.203.1). **Delivery facts are the page's to edit until Ready to
  Pay**: source, pickup or label, collector and tracking number save through
  the order like any other field; a purchaser's change past Draft is
  material — back to Draft for the manager's change-review — and a new
  tracking number moves the linked package rather than minting a second one.
- **The phone PO page carries the same stage panel and a Delivery fold**
  (v1.161.0). Its status card keeps the two-screen structure of v1.154.0;
  under the dots, In Transit shows the linked package's Shippo journey with
  **Refresh** (or who collected a local pickup), and a finished dot, tapped,
  swaps the card body for what that stage recorded, with a way back. The
  *Before you submit* list gains a *How the goods get here* row.
- **The phone's *Order details* are the desktop's five tabs, as folds**
  (v1.162.0): Delivery (source, warehouse, label or pickup, tracking),
  Cost Payment, **Commission** (RMB Flow Create / Business Account transaction search
  under the maths since v1.345.1; the summary reads *· Paid* once a linked
  payment or legacy screenshot is on file), Notes & files, Activity —
  same order, same names.
  Each is one card (`PhFold`): closed, the title with its answer read back;
  open, a tinted header ruled off from the fields in the same card. An amber
  mark means the next step is waiting on the section, a blue one that it has
  unsaved edits. Commission is a manager's to edit until Ready to Pay and
  read-only for everyone else, with the projected earnings under it; the
  Cost card no longer repeats the rate or the PayPal id. The stage opens its
  fold (Draft → the first amber one, In Transit → Delivery, Ready to Pay →
  Commission) and any fold can be opened by hand. (The **Review order** step
  of the capture flow carried the same folds and Cost card from v1.162.0 to
  v1.169.0; it is products-only now.) On the phone, a manager's Reviewing →
  Ready to Pay opens a **Commission sheet** — Delivery and Payment read back
  as ✓ rows, purchaser and rate to confirm — that saves and advances in one
  tap.
- **The desktop list opens on the orders card** (v1.147.2). The four KPI
  tiles and the subtitle that sat above it since the first release are gone:
  they were computed in the browser over whatever the stage and category
  filters showed, with no reporting window, and the dashboard now states
  those figures properly. The card head's line count and the per-row
  unpriced badge stay.
- **Two profits per PO for managers** (v1.149.0): **Unrealized** is the
  projection the PO always had — margin on the priced lines at "Sell / Unit",
  less other fees — and is what a purchaser still sees as plain "Profit".
  **Realized** is what the units earned on Done sell orders, at the
  sell-order price less what the unit cost — its share of a negotiated lot
  price when the header states one, else its unit cost, plus the fee share
  (v1.149.4) — net of the commission actually paid to the purchaser: the
  projected commission as the dashboard and spreadsheet show it, over priced
  lines, on the PO as bought and clamped at zero (v1.149.4 — an unpriced line
  contributes nothing to it, cost included); null until something sells, so
  a partly sold PO reads low until the rest goes and says so with a sold
  count. Desktop list: Unrealized rides the Profit column toggle; Realized
  has its own **Realized profit** toggle in the Columns picker (v1.171.0),
  on by default and offered to managers only — until then it hid with
  Profit. PO edit page: a realized block on
  the cost tape with a sold meter. Phone: the money card carries both and the
  list row a Realized line. Purchasers and a manager previewing as purchaser
  get none of it — since v1.177.1 the API leaves the `realized` and
  `sellOrders` keys out of their responses rather than sending null.
  Other fees amortize over the PO as bought (`qty_purchased`)
  from the same release, so a partial sale no longer moves the fee share.
- **Managers see each line's final sell price** (v1.147.0): the qty-weighted
  unit price over the Done sell orders that name the line, with the sold
  count after it when a partial sale left units on the PO. It sits beside
  "Sell / Unit", which stays the projection that feeds commission. Computed
  on read from sell orders, never stored or editable; purchasers and a
  manager previewing as purchaser get neither the column nor the value, and
  since v1.177.1 not even the `finalSellPrice` / `finalSoldQty` keys in the
  API response.
- **A PO keeps what was bought** (v1.510.1). A sale takes units off the stock
  line but leaves the PO alone: the PO page, its unit total, the list's units,
  revenue and profit, and the PO's change log all read the bought quantity
  (`qty_purchased` once part of a line has sold). A qty edit on the PO sets
  what was bought and moves the stock left by the same amount. It can't go
  below what has sold, and a sold-out line's qty can't change, however it
  sold out (v1.511.5). The inventory page edits the stock on hand. Review mode
  counts each line against its stock left, and Apply count and Approve write
  the bought qty that leaves that count, keeping units already sold (v1.511.5,
  RS-689). A qty edit on a line part of which has sold must name the qty the
  page loaded, or it is refused with "Reload this PO"; the editors send a qty
  only when it was changed.
- **Purchasers edit until the review closes.** A material edit sends the PO
  back to Draft and raises a change-review dialog for the manager, showing the
  full field and line diff (v1.97.0). Notes, photos and attachments don't
  trigger it. A reverted order is a Draft that was already submitted, so
  deleting it archives rather than wipes. The window used to run until Done;
  it now ends at Ready to Pay (v1.132.0).
- **Ready to Pay sits between Reviewing and Done** (v1.132.0): the review is
  finished and the purchaser's commission is owed; Done means it was paid.
  The book closes at Ready to Pay — lines, costs, payment reference and
  ownership freeze, notes still append, line goods edits refuse
  — and the PO's lines read Done for every stock and sellable bucket. Managers
  and the owner are notified when a PO reaches it. The stage is a PO stage
  only: it can't be written as a line status. Payment review keeps a manager
  a few fields until Done. A line's **sell price** can still be changed from
  the desktop PO page's line drawer (v1.191.1), and the PO's **commission
  rate** from the Commission tab or Review mode's Commission card (v1.445.0,
  RS-569), so the commission projection can be corrected; Save stays on the
  PO. The **Notes & files** tab (the note and Submission files) stays live
  for a manager too (v1.445.0). The phone keeps all of these read-only past
  review, and a purchaser can't change them.
- **Sold is a flag beside the stage, not a stage** (v1.246.0). A PO at In
  Transit, Reviewing, Ready to Pay or Done whose every line with units is at
  the `Sold` line status is sold; a Draft never is. Nobody sets it: it is
  read off the lines each time (`soldFlagSql` in `services/orderSold.ts`), so
  a line added, transferred, re-counted or walked off Sold changes it with
  nothing else to do, and the stage never moves because of a sale. A PO that
  sells out at Ready to Pay is "Ready to Pay · Sold" and still waits for the
  commission; reaching Done it reads "Done · Sold".
  - **Where it shows.** A Sold badge beside the stage pill on the desktop and
    phone PO lists and beside *Order status* on both PO pages. The desktop
    list's stage chips count every PO under its real stage, and a separate
    Sold); the phone has a Sold chip after the stages. The Sold chip's count
    includes Done POs before it is clicked, and is what the click shows
    (v1.247.1). `GET /api/orders` takes `status=Sold` as the flag;
    `excludeStatus=Sold`, which an older phone bundle sends beside Done,
    excludes nothing (v1.247.1). `status=Done` means the stage, sold or not.
    The spreadsheet's Status cell reads `Done · Sold`.
  - **Managers only.** `sold` is sent to managers alone; everyone else,
    a manager previewing as a purchaser included, gets no key and an empty
    Sold filter. A Sold chip left on drops when the desktop list is
    previewed as a purchaser, instead of emptying it (v1.247.1).
  - **Before v1.246.0** Sold was a lifecycle after Done (v1.164.0): the
    desktop chip rail split Done in two and the inventory editor refused to
    walk a line off Sold. Migration 0173 moved those POs back to Done; their
    old `Done → Sold` activity rows are no longer shown, on the PO or on the
    Activity page (v1.247.1), and a reopen from Sold reads as one from Done.
    A `sold` written after 0173 — by the old instance still serving through
    a deploy, or after a rollback — lands as `done` (0174, v1.247.1).
  **The Sold-out panel names the sell orders that sold it** (v1.174.0): each
  Done sell order naming one of the PO's lines is shown with its customer and
  units, and on desktop it links to the sell order. On the desktop PO page it
  sits above the stage panel at whatever stage the PO is sold (v1.246.0); the
  Done panel shows the same list while the PO is only partly sold, and the
  phone lists the ids beside the sold count. Managers only.
- **Any manager takes a PO into Reviewing and Ready to Pay, whatever its
  warehouse** (v1.168.0). The v1.132.0 rule that reserved those two moves for
  the manager linked to the PO's warehouse is gone, on both shells and in the
  API; the warehouse's manager in Settings is a contact, not a gate.
- **A PO has a manager: the manager who took it into review** (v1.203.0).
  - **How it is set.** A manager who moves a PO with no manager into
    Reviewing, Ready to Pay or Done becomes its manager, without being
    asked.
  - **Taking over.** When a *different* manager later moves the PO, forward
    or back, a dialog asks first: *‹X› is the manager of PO-n*. There are
    three choices:
    - **Make me the manager** moves the PO and takes it over.
    - **Keep ‹X›** moves the PO and leaves X in charge.
    - **Cancel** moves nothing.
  - **Where it asks.** Every door that moves a PO asks the same way:
    - the desktop PO page's Save
    - Review mode's *Move to Reviewing* and *Approve for payment*. One
      review-mode visit asks once: *Keep ‹X›* given on the way in carries to
      Approve while X is still the manager (v1.203.2).
    - the phone's next-step button, whose answer rides through the Ready to
      Pay and Done sheets
  - **A page that is out of date still asks the right question** (v1.203.2).
    Each move sends the manager the page showed. If another manager has taken
    the PO since, the server refuses the move, the page asks about the
    manager it named, and then moves.
  - **Where it doesn't ask.** The hand-off (Draft → In Transit) never asks.
  - **It sticks.** The manager stays through a send-back to Draft, so a
    re-submission returns to the same manager. It changes only through a
    takeover; there is no picker.
  - **Only while still a manager** (v1.203.2). A user who is demoted or
    deactivated stops counting. Their POs read as having no manager, and the
    next manager move stamps the mover without asking.
  - **Who sees it.** Everyone, purchasers included. It shows as *Manager
    ‹name›* in the desktop PO header and in the phone Order status card.
  - **The record.** Each set or takeover is a *Manager changed* entry in the
    activity log, right after the move that made it.
  - **Existing POs** were filled in from history: each got the manager who
    last moved it into Reviewing or, failing that (v1.203.2), into Ready to
    Pay or Done. Only users who are still managers count. POs a manager
    jumped straight from Draft have no such record, so they start empty and
    fill in on their next manager move.
- **Review mode: a manager counts a PO against the box that arrived** (v1.188.0,
  desktop only; called *Box check* until v1.189.2). **Review mode** in the PO
  page header, primary at Reviewing and present at every stage, opens `#/purchase-orders/<id>/check`: a full-width
  page with no sidebar.
  - A click on a row of the desktop PO list opens that PO. Until v1.495.2
    (RS-664) it unfolded a drawer of the PO's lines under the row instead.
  - Each row of the desktop PO list has its own Review mode button (package
    icon, left of the download button), for managers only. It's hidden in
    purchaser preview (v1.201.0).
  - Opening it on a Draft or In Transit PO asks *Move PO-n to Reviewing?*,
    because Approve is only offered at Reviewing (v1.201.0). The choices are
    **Move to Reviewing** (moves the PO, then opens), **Open without moving**,
    and **Cancel**.
    - Reviewing and later stages, and archived POs, open with no question.
    - The question names the stage in the reader's language, from the PO's
      lifecycle (v1.202.1).
    - Only the stage the question named moves. The server checks it under the
      row lock (`fromStage`, v1.202.1). A PO that has since passed Reviewing
      just opens. One sent back to Draft is asked again, and the list row or
      PO page shows its real stage.
    - Moving a Draft needs everything the hand-off would have collected:
      source, delivery, tracking, payment method and the proof rules
      (v1.202.1). A Draft missing one stays Draft, and the server says what is
      missing.
    - A move the server refuses, such as the proof rules for leaving Draft,
      shows its message, and the page stays put.
  - Opening and leaving the check re-reads the PO, so neither page works from
    the other's stale copy. A PO page with unsaved edits refuses to open it
    (v1.189.1).
  - Each row carries its product's `#` on the PO (the stored one since
    v1.234.0, so regrouping the rows never touches it), and a RAM row shows
    its device type (Desktop / Server / Laptop) beside the class, rank and
    speed chips (v1.190.0).
  - Every line's count starts at its full qty (v1.188.1). Ticking the
    checkbox confirms the line at the count it shows, and a ticked line sinks
    below a *Checked* divider, newest first, with an Undo.
  - Checked is its own state, never inferred from the count. Lowering a line
    with − turns it amber and takes its tick away; ticking it then confirms
    the short count (v1.190.0). Finish review lists the lines checked short.
  - **A short count can be applied to the PO** (v1.410.0, RS-511). Under a
    count between 1 and qty − 1 sits **Apply N**, which sets the product's
    qty on the PO to N. The line stays checked, or is checked by the click,
    since those units were counted. A product with serials on file opens
    its Edit drawer instead, with qty already at N, so the manager removes
    the serials that didn't arrive. Finish review's short list has **Apply
    all counts**, which writes every short line without serials in one save.
    A line held by a shipped sell order has no Apply. A qty lowered in the
    Edit drawer also keeps the line's tick now, and only a raised qty resets
    it.
  - **The count can be typed as well as stepped** (v1.260.0). Clicking the
    number between − and + selects it. Enter or leaving the field saves it,
    and Escape restores it. The count is held between 0 and qty and meets
    the same rules as −, and − / + still step it; inside the field the + −
    keys step the typed number. A switch to another window
    mid-edit saves nothing. A scanner firing into the field goes to the scan
    box instead.
  - **A line lowered to 0 is *Not in the box*** (v1.212.0). It shows in red
    with its own legend chip, not as partly counted. It still needs its own
    tick, and the row keeps the tag once ticked.
  - **Edit** (pencil, or lowercase e) opens the PO page's line drawer on that
    line, so the manager fixes the specs, qty or cost to what actually
    arrived. Confirm writes it with the same rules as the PO page (brand
    confirmation, required fields, serial checks). An edit that changes the
    qty clears that line's tick, since the new units were never counted
    (v1.190.0). Photos are still edited on the PO page.
  - Flags, extra items and *Send flags to purchaser* are gone (v1.190.0):
    a problem is fixed with Edit instead of reported. Past
    `box_check_flagged` events still show in the PO history.
  - **Check all remaining** ticks every line still at its full count, and a
    line already at qty 0 (v1.213.0). It leaves amber and red lines for their
    own tick.
  - The scan box takes a label scanner. It matches an exact part number, then
    a prefix, then a recorded serial, then any part number holding the text
    (v1.222.0), and ticks the line it lands on at its count. A scan goes to a
    matching line still open first, then an amber one. A prefix that fits
    lines with different part numbers ticks nothing and names them. A scan
    that lands on a line counted 0 ticks nothing and asks for the count to be
    raised first (v1.212.0). On a line already at qty 0 it says so instead:
    only an edit can put units back (v1.213.0).
  - **Typing in the scan box filters the list** (v1.222.0).
    - Once typing pauses (150 ms), only the lines Enter could land on stay:
      a part number holding the text anywhere, ignoring separators and case;
      one a label extends; or a whole recorded serial. A scanner's burst ends
      in Enter inside the pause, so a scan never flashes a filter.
    - Enter follows the order above, so the filter can show two part numbers
      while Enter ticks the exact one (`M393A4K40DB3` beside
      `M393A4K40DB3-CWE`).
    - A fragment that fits several part numbers ticks nothing. The text and
      its list stay up, the box lets go so ↑↓ and Space pick a row, and the
      message names the first five parts. Space, + − and e ignore a selected
      line the filter hides.
    - × clears the filter. Escape in the box clears the text and then
      leaves the box. On the page, Escape clears a leftover filter before it
      leaves Review mode.
    - The filter changes only the rows shown. The tally, Finish review and
      Approve always count the whole PO, and *Check all remaining* is
      disabled while a filter is up.
  - A scan works with nothing focused: a character typed onto the page that
    is not a shortcut starts the scan in the box, so a label never runs as
    shortcuts. The shortcuts are ↑↓/j k, Space, + −, lowercase e and /; a
    scanner sends uppercase. Escape closes the drawer or a dialog first
    (v1.189.1).
  - Progress is saved on the server (`order_line_checks`), so a reload or a
    second manager sees the same count. Last write per line wins; there is no
    live sync. Nothing can be changed until the saved count has loaded, and
    changes still waiting to save go out when the page is left (v1.189.1).
  - Once every line is checked, **Approve for payment** at Reviewing moves
    the PO to Ready to Pay (re-reading the stage first). Short lines don't
    block it.
  - **Approving prints the box's label** (v1.327.0, RS-378). It is drawn
    and printed as Pack mode's labels are (see *Sell orders* → *Each packed
    product prints its label*), and prints before the page leaves for the PO
    page. It reads
    *Purchase order · <warehouse>*, the date, the PO number, *Purchaser
    <the PO's purchaser>*, and the counts: the products with a unit counted,
    by #, and those units. A line counted 0 is in neither.
    - It goes over Bluetooth when the label printer is on, else through the
      print dialog. *Print when approved* in the label settings turns it off.
      It is Review mode's own setting (`review.labelAuto`, v1.329.0, RS-382);
      until then it was Pack mode's (`pack.labelAuto`). Approve stays busy
      until the label is out (v1.332.2, RS-389). Before that it came back
      while the label printed, and a second click tried to approve a PO that
      had already moved.
    - The page head carries Pack mode's printer bar: status, Connect, Print
      label and the settings menu, whose button shows *Auto* or *Manual*.
      Both pages share one connection, the stock and the language. A refused
      or cancelled approval prints nothing.
  - **Checking a line prints its product's label** (v1.448.0, RS-573).
    While the Bluetooth printer is on, a tick prints one label. That covers
    the checkbox, Space, a scan, and each line *Check all remaining* ticks, in
    `#` order. The label reads the PO number and warehouse, then the line's
    `#` with the units counted at its right (v1.450.0, RS-575). Next comes
    the part number in mono, shrunk to fit, which is left out when the line
    has none. Last is the spec in smaller type: the item name (brand,
    capacity, generation) and then the row's spec chips without the device
    type (class, rank and speed for RAM; form factor, health and condition
    for drives). A line counted 0 prints
    nothing. Unticking prints nothing, and ticking again prints again. With
    the printer off, waiting or unsupported, a tick prints nothing and opens
    no print dialog. *Print when approved* governs only the box label.
  - **Lines ticked at 0 are set to qty 0 on Approve** (v1.213.0; in v1.212.0,
    which never reached prod, Approve deleted them). They stay on the PO, so
    every line keeps its `#`.
    - Finish review lists them and the button reads *Set n to 0 & approve*.
      A line already at qty 0 isn't sent again.
    - They are zeroed first, through the PO page's own line PATCH, and then
      the PO moves. Ready to Pay is closed-book. A line committed to a
      Shipped or Awaiting-payment sell order can't drop below that, and then
      nothing moves.
    - If the move is refused or a manager re-ask is cancelled, the lines stay
      at 0, and the page re-reads the PO with the PO still at Reviewing.
    - A goods total that follows the lines drops by their value. A negotiated
      lot price stays, and Finish review warns about that.
    - When every line is at 0, Approve is disabled: nothing arrived, so there
      is nothing to pay for.
    - Only Review mode's Approve zeroes them. Moving the PO from the PO page
      or the phone leaves 0-counted lines at their full qty.
  - **A payment that doesn't match the total cost is called out** (v1.225.0).
    See *A manager is warned when the bank paid something other than the
    PO's total cost* below for the banner and the question at Approve. Here
    the comparison is against the total the PO will have after Approve, so
    ticking a line at 0 can raise the warning or clear it before the click.
  - The side panel (the selected line and Finish review) stays beside the
    list as it scrolls and is never taller than the window; on a short screen
    it scrolls by itself (v1.230.1). At 1100px wide and below it drops under
    the list.
  - The endpoints (`/api/orders/:id/checks…`) 403 anyone whose real role is
    not manager. The page and button are hidden from a manager previewing as
    purchaser, and the route bounces them without leaving a Back entry
    (v1.189.1).
  - **Review mode prices the PO for the commission** (v1.296.0). Each row
    has a *Sell / Unit* field beside the count: the line's sell price, the
    projection the commission is paid on. Enter or leaving the field saves
    it straight to the line (the inventory line PATCH, audited as `priced`),
    Escape puts it back, and a blank unprices the line. A comma counts only
    as a thousands separator (v1.310.1), so `12,50` is refused rather than
    saved as 1250. Lowercase `p`
    focuses the selected row's price; the key legend says so.
    - An unpriced line whose part number is on the Market board shows the
      board's value as a ghost in the field — the last recorded price, else
      the average sell, else the team's own 30-day average, the same figure
      the line drawer offers as *Suggested sell* — and Enter on the empty
      field takes it, as does the *Use $n* link under it. **Fill from
      market** in the tally bar prices every unpriced line that has a value
      in one click and says how many it priced.
    - At Ready to Pay the row's Edit drawer opens view-only with the sell
      price still live, and its Save writes the price the same way
      (v1.444.1, RS-567). Before that the drawer sent the whole line, which
      a closed-book PO refuses.
    - A priced row shows its margin under the price; one priced below cost
      reads *below cost* in red and the save toasts a warning.
    - The tally bar's right half counts the priced products with its own
      meter and shows **Purchaser earns** live, by the Commission tab's
      formula (goods or negotiated lot price plus fees, revenue over priced
      lines, the rate, the cost back on a self-paid PO) and over the qty
      Approve will leave, so a line ticked at 0 earns nothing.
    - A **Commission** card in the side panel carries the rate (editable
      through Ready to Pay, read-only at Done since v1.445.0), revenue, cost
      with the fee broken out, profit, commission and
      the total, with the unpriced count. The Compare card shows the
      selected product's sell price, its market reference with the basis
      and age, and the final sell price once it has sold. Finish review
      lists the unpriced products, which count as $0 until priced; they
      don't block Approve. The pure maths lives in `lib/reviewPricing.ts`.
  - **Linked sell orders price the PO** (v1.416.0, RS-522). **From sell order**,
    beside *Fill from market*, sets each line to what the sell orders naming it
    charge, in USD: the qty-weighted average when there are several, over every
    order except Closed or archived ones, ignoring sell lines at qty or price 0.
    It replaces a price already on the line and leaves a line with no such order
    alone. Each price goes through the inventory line PATCH and is audited as
    `priced`. There is no preview or Undo. Manager only: a purchaser's
    `GET /api/orders/:id/sell-order-prices` answers 403, and they see only the
    resulting price, with no sell order, customer or source.
  - **A sell order sheet prices the PO** (v1.313.0, RS-347). Drop the
    buyer's filled sheet (`.xlsx`) anywhere on the product list, or pick it
    with **From sheet** beside *Fill from market*; while a file is dragged
    over the list the shared dropzone shows. Only the Part Number and Unit
    Price columns are read, by the Market import's reader, and each PO line
    is matched by canonical part number — every line with that part gets
    the price. Nothing is written until **Apply**.
    - While the sheet waits, one strip in the list's head (where the scan
      hint was) holds the file, a **USD / CNY** switch that re-reads the same
      file (a price that names its own currency keeps it), the FX ledger's
      rate when yuan were converted, the counts — to apply, repriced,
      unchanged, kept, skipped (hover for not in the sheet / can't be matched
      / parts the sheet prices that this PO lacks) — and **Cancel** /
      **Apply n prices**. Escape cancels it; counting keeps working. Another
      file dropped meanwhile is refused; Cancel first (v1.313.1).
    - Each row says what the sheet would do: the incoming price in blue,
      with the yuan and the sheet row under it; a typed price it would
      replace struck through beside it, with **Keep $x** to hold that one
      out of Apply; *Already at the sheet price*; *Not in sheet*; or why it
      can't be matched — no part number on the line, no price or an
      unreadable one on the row, another currency, or the part listed at two
      prices, or at a price and at 0 (all shown; the manager types it;
      v1.313.1).
    - The incoming price is a field like any other (v1.313.1): a price typed
      over it, or a blank, is saved at once and held out of Apply as *Keep*
      holds one; a line held unpriced reads *Left unpriced*.
    - The tally's **Purchaser earns** reads current → with the sheet, its
      meter shows the incoming prices striped, and the Commission card shows
      the figures with the sheet applied.
    - Apply writes each price through the inventory line PATCH, as a typed
      one goes, so each is audited as `priced`; the toast says how many were
      priced and repriced and **Undo** puts every previous price back,
      except on a line retyped since (v1.313.1). The
      Compare card names the file and figure a price came from, until the
      page reloads. Sheet prices are not market data points; the Market
      page's import is for that.
- **AI review checks every product of a PO in Review mode** (v1.245.0, desktop,
  managers). Off by default; **Settings → General → AI review of purchase
  orders** turns it on and sets a per-PO cost cap, the provider and model
  (v1.474.0: any provider on Settings ▸ AI models; Default uses its default
  model), and whether part numbers may be looked up on the web.
  - Moving a PO to Reviewing queues a review in the same transaction. A
    background loop runs it within seconds. Moving the PO back to Draft or In
    Transit cancels a review that hasn't run yet, and so does archiving it
    (v1.247.1). **Re-run** in the card runs one on demand, even with the
    automatic review off. The card keeps the last finished review's findings
    however many runs failed after it (v1.247.1).
  - Each line is checked against four sources:
    - its **part number**, decoded by the makers' schemes;
    - its **label read**: the scan's own extraction, or the photo read again
      when there was no scan or the part number disputes the line. A RAM read
      goes through the same part-number correction the scan form applied, so
      a part # the scan already fixed is not disputed with its misread
      (v1.247.1). Only RAM, SSD and HDD photos are read again;
    - the **web**, only for a RAM part number no scheme decodes, or a drive
      with no label read, and cached per part number. Never for a placeholder
      (`N/A`) or a Mixed lot's synthetic part number, and a listing's brand
      (often the server maker's) is not taken (v1.247.1);
    - its **market value**, the Market board's basis: the last price, else
      the average sell (v1.247.1).
  - The part number and the label agreeing against the line is an error. One
    source alone is a warning. A blank field gets a suggestion. When the label
    backs the line against its part number, the part number is flagged as a
    possible misread (HMAA/HMA8, PZ/PDZ, O/0) instead of the spec. When one
    such reading fits every spec the line names, the specs are judged by
    that reading, so only the part number is flagged (v1.247.1).
  - DDR3 speeds stored as the PC3 rating and kit part numbers' per-module
    capacity are not flagged.
  - The **AI review** card in Review mode shows the run's state and the
    selected product's findings, with a jump to other flagged products. Rows
    with open findings carry an *AI n* chip.
  - **Apply** writes the suggestion through the ordinary line edit, so it is
    audited as `line_edited`. It goes through the editors' spec cascade, so a
    Form fix brings its Device along (and answers that finding too) instead
    of being refused half-way (v1.247.1). **Dismiss** hides the finding, and a
    re-run keeps it dismissed. Nothing changes a line without a manager.
  - A finding whose line has been edited since the review shows as changed
    and can't be applied; Apply reads the findings again first, so an edit
    made in another tab is not written over (v1.247.1). A cost finding goes
    stale once the unit cost changes (v1.247.1).
  - When a review finishes, the PO's manager is notified (all managers if the
    PO has none) and an `ai_review_done` event joins the PO's history, worded
    on the PO and on the Activity page and shown to managers only (v1.247.1).
    Each run records its cost.
  - The manual sweep it automates is written up in
    `docs/po-spec-audit-runbook.md`.
- **A company-paid PO names the payment that funded it before it leaves
  Draft** (v1.115.0) — the transaction ID is required, and the advance is
  refused without it for every actor, a manager stage-jump and carrier movement
  included. Self-pay POs are unaffected. The rule governs only orders created
  after it reached the environment, so POs already on file stay exempt. Mobile
  gained the field as an input; it used to be read-only there. **The ID must
  also be a payment our PayPal account made** (v1.150.0): at the same door,
  it is checked against the PayPal transactions the Payments sync holds, and
  an ID none of them carries is refused with the ID named — a typo or an
  invented ID used to be accepted and left the PO unable to reconcile. An
  unknown ID in PayPal's own 17-character shape first pulls PayPal once, so a
  payment PayPal already reports does not wait for the six-hourly sync; a
  placeholder such as `CASH` is refused at once, without the round-trip
  (v1.155.1). PayPal itself reports a payment up to three hours late, and
  the refusal says so. When the pull itself fails — PayPal down, key
  expired — the refusal says PayPal could not be reached rather than
  blaming the ID, and each user gets three pulls a minute before the guard
  judges the synced table as it stands (v1.157.1). The check is live only
  once a PayPal account has synced into the environment, so a dev box
  without keys is unaffected; a linked, ignored, pending or reversed row
  still counts as existing, and Mercury legs do not.
- **A purchaser submits only their own Draft** (v1.392.1). `POST /api/orders/:id/advance`
  answered any purchaser for Draft → In Transit; it now answers 404 for
  someone else's PO, the same as opening it, so the refusal no longer
  describes an order the caller can't see. The hand-off already took this rule.
- **Leaving Draft is a hand-off, asked in one dialog** (v1.142.0; a
  *checkpoint* since v1.159.0 — each section the order already answers folds
  to a ✓ row with a *Change* button, only the unmet ones open, and a page that
  holds everything is one click; the body may omit any field and the server
  fills it from the order). Clicking In Transit on a Draft — the desktop
  stepper or the phone's advance button — opens *Mark as In Transit*: the
  receiving warehouse, the order's **source**
  (Facebook / Local / Reddit / Other, the same set tracked packages use), and
  how the goods get here: **Local pickup** (who collected it, from a member
  picker) or **Shipping label** (paste the tracking number; the carrier is
  recognised from its shape, as on Add-package). Then who paid. The
  **Business Account** (*Company card* until v1.317.0) named a method, PayPal
  or Cash: PayPal keeps the transaction-ID rule and offers the optional
  screenshot that reads the ID; Cash lifted that rule but needed its own proof
  (v1.153.0, below). Since v1.403.0 the Business Account is always PayPal or
  Mercury, and Cash is gone (see *Business Account payments* below).
  **A person** — any active manager by name, or the
  purchaser (*Self-paid* until v1.317.0) — asks for no method and no ID — it
  is reimbursed, not matched against the bank — but **requires the chat with
  the seller** as a Submission attachment (any
  Submission file on the order counts). The dialog asks for nothing else —
  the purchaser and commission rate left it in v1.162.0 for the Commission
  tab / fold and the phone's Ready-to-Pay sheet.
  Confirming writes everything, creates the tracked package for a label
  (linked to the PO, carrying its source), and advances, in one transaction —
  a refusal leaves nothing behind. The hand-off is the owner's or a manager's;
  the desktop asks for unsaved page edits to be saved first. Every field it
  changes is on the activity log, beside a *Handed off* entry naming the
  collector or the package. The chat rule is enforced in the advance itself,
  so a manager stage-jump and the carrier poll hold to it too, and it is
  grandfathered by a cutoff stamped when the release reached the environment,
  exactly like the transaction-ID rule. Since v1.171.1 the **receiving
  warehouse is a blocker** too (`missingWarehouse`, first in the list, held
  against every door — a PO with no warehouse is stock with no location),
  a pickup needs its collector on the page as well as on the server, a
  section of the checkpoint that was ever open stays open (no more folding
  mid-typing), the transaction id follows the method (handing off, or
  saving, as Self or Cash clears a saved PayPal id), and both shells ask for
  unsaved page edits to be saved before the checkpoint or any other stage
  move (the phone used to open the sheet over them and lose them).
- **The desktop list's In Transit chip says how the goods are coming**
  (v1.155.0). A PO in transit by carrier reads `In Transit | UPS` (FedEx,
  USPS) and the chip links the carrier's tracking page for the hand-off's
  package, in a new tab; a local pickup reads `In Transit | Local`; a PO that
  left Draft before the hand-off existed keeps the plain chip. The phone list
  still shows the plain chip. **Under the chip, the box's own state**
  (v1.156.0): the tracking number, linked to the same carrier page, and
  `Est. Tue, Sep 22` once the carrier has given a date — *Delivered* or
  *Delivery exception* instead once it says so, because the PO itself stays
  In Transit until a person receives it.
- **The PO page shows the box's journey while the order is In Transit**
  (v1.156.0). Between the stepper and the order details a *Shipment* block
  reads the hand-off's package: its status chip, `UPS · 1Z…`, a
  Tracking added → In transit → Delivered timeline (a delivery exception
  stops the bar with the carrier's words under it), the arrival date, the
  carrier link, and when the carrier last reported. It comes from Shippo's
  webhook and the 45-minute poll. Since v1.160.0 it lives inside the status
  card's stage panel and carries a **Refresh** that asks the carrier now (the
  PO's owner may call it, not only the box's creator); a local pickup shows
  who collected it instead, and a PO that left Draft before the hand-off
  existed says so and points at the Delivery tab. The box is the order's
  for good once the carrier marks it delivered (v1.171.1): a flip to pickup
  or a re-typed number is refused with a 409 rather than putting a delivered
  box back on the Shipping page's *Needs you* (where Create PO would mint a
  second PO for the same goods). A number that sits on another member's
  standalone box is refused too — one's own, the PO owner's, or a manager's
  pull still links it — and a PO minted from a tracked box is born knowing
  it came by label.
- **The desktop list has a Total cost column** (v1.156.0), after QTY: the
  goods figure the dashboard uses (the stored total, else the line sum on
  what was bought) plus other fees, with `incl. $12 fees` under it when fees
  exist; sortable, in the Columns picker, on by default. A user who had
  pinned the picker before this release ticks it on once — the saved set
  lists what is shown, and a new column is not in it.
- **The desktop list has a Paid by column** (v1.301.0), after Commission:
  who paid the purchaser their commission, the same record as the Commission
  tab's *Paid by*. Since v1.302.0 it is read-only for every role; v1.301.0
  had a picker in the cell. The record is made on the PO page, by the
  linked commission transaction (v1.345.0) or a legacy screenshot upload. A manager sees a PO
  with a bank payment linked as its commission as a *Business Account* chip
  (*Company paid* until v1.317.0) that opens that payment. It is sortable,
  in the Columns picker and on by default. Unlike Total cost above,
  migration 0188 added it to every saved column list, so nobody has to tick
  it on.
- **Cost payment and Commission payment chips** (v1.484.0, RS-618). The
  Payment, Commission and Paid by columns became two: *Cost payment*, right
  after Total cost, and *Commission payment*. Each is one chip, `payer |
  amount`. Cost payment names who paid the supplier (*Business*, a person, or
  *Self-paid*). For a manager its amount is the bank-linked total in $ or,
  without one, what the RMB Flow has booked toward the cost in ¥ (the list's
  `acctPaidCost`, voided entries left out). Commission payment names who paid
  the commission (*Not recorded* until someone has) beside the commission
  itself, for every role. For a manager each chip opens Accounting filtered
  to that PO and kind, purchase or commission, over all dates
  (`/accounting?po=…&kind=…`). A bank-paid one also has a small cash icon
  that opens the PO's rows on Payments. The column ids stayed `payment` and
  `commission`, so saved column lists still work. The old Paid by column
  below has been folded into Commission payment.
  Since v1.485.0 (RS-619), a manager's chip shows a small amber **?** when
  it names a manager but nothing backs the payment: a cost whose *Paid by* is
  a manager (since v1.486.0; a purchaser who paid their own PO is not
  flagged), with no RMB Flow entry and no bank row linked, or a commission
  paid by a manager with no commission entry. The tooltip says to record it
  in Accounting, and the chip itself opens there. The Business Account, the
  legacy *Self-paid*, and *Not recorded* never get one. The list sends
  `acctPaidCommission` beside `acctPaidCost` for this.
- **The cost's Paid by names who paid the supplier** (v1.317.0): the
  **Business Account** — the company's Mercury and PayPal money, the only
  kind the Payments page links to a PO — or **a person**, any active manager
  by name, or the purchaser when they are not one. The picker is a select on
  every surface the payment picker already had (below); picking a person
  keeps the chat-screenshot rule, the Business Account keeps Method and the
  transaction-ID and auto-link rules. Stored as the same `payment`
  (`company` / `self`) plus `orders.paid_by` (migration 0198), which named
  the purchaser on every self-paid PO that existed. The list's Payment cell
  and its filter chips read *Business* or the person's name; a change is one
  *Paid by: ‹from› → ‹to›* Activity line. **The cost comes back to whoever
  paid it**: the Commission tab adds it to the purchaser's earnings only when
  the purchaser paid, and reads *Cost reimbursed to ‹name›* when a manager
  did; Review mode's money panel follows the same rule (v1.317.3). The
  spreadsheet export's *Payment method* row names the payer too. **A new
  owner takes over a payer that was the old owner** (v1.317.3): reassigning
  a self-paid PO, on the PO page or at hand-off, moves Paid by with it, with
  its Activity line, as Self meant before it named a person. A manager who
  paid stays the payer, and so does a payer the same save picked. Since
  v1.317.4 a save that hands the PO over can't pick the old owner, who no
  longer paid for their own PO, and the Paid by select offers the new owner.
  **Once a manager has booked the cost, Paid by is a manager's** (v1.318.2).
  A purchaser's PO save or hand-off that would change the payment or Paid by
  of a PO with a live paid-out cost entry in the RMB Flow is refused (403),
  because the payer sync would void or move the manager's entry. Saves that
  leave the payer alone go through. The purchaser's Paid by select is
  disabled on both PO pages and both hand-off surfaces, with *A manager has
  booked this PO's cost*; a voided entry, or a commission entry alone, locks
  nothing.
  Only a payer a save picks is checked: the one on file passes as it is,
  even a manager deactivated since, so a hand-off or a save never fails on a
  field nobody touched.
- **The Actions column is pinned to the right edge** (v1.294.1). When the
  desktop list is wider than its card and scrolls sideways, the Actions
  header and cells stay put at the right while the other columns slide
  underneath them, with a soft edge on the cell's left while anything is
  hidden there. Sell orders and the inventory lot table pin theirs the same
  way. A table that fits its card shows no edge and looks as before.
- **One payment picker on every surface, and a cash payment needs a
  screenshot of the amount** (v1.153.0). The desktop Submit and Edit pages,
  the phone's Review and Detail screens, and the hand-off dialog and sheet
  all share one component: *Paid by* (the Business Account or a person since
  v1.317.0; Company card / Self-paid before), then, under the Business
  Account, *Method* (PayPal / Cash), then a proof panel whose heading
  states what the chosen path needs before anything is typed — the
  transaction ID plus the optional screenshot that reads it (since v1.167.0
  that screenshot is itself a `Payment` attachment on the PO — listed as a
  chip beside the drop box, still there after a reload, shown read-only when
  the PO is locked, and the ID is read off it in the same upload — and since
  v1.170.0 appended to the stored file name, so a chip reads
  `<date>-paypal-<amount>-<TXNID>.jpg` and matches its ledger row on sight); a
  **screenshot of the total amount handed over** for cash (the receipt, the
  counted cash, or the chat where the amount was agreed); the chat with the
  seller for a self-paid order. A company PO whose method was never asked is asked in the
  hand-off rather than assumed to be PayPal. The cash screenshot is the third
  proof-of-payment rule: a company-cash PO created after the release refuses
  to leave Draft — hand-off, manager stage-jump, carrier poll — until one is
  attached, with a 409 that names the fix; earlier POs are exempt by the same
  cutoff mechanism as the other two rules. Cash proof lives in a **`Payment`
  attachment bucket** of its own (the activity log calls it *Payment proof*),
  apart from Submission receipts and manifests, so a lot manifest cannot
  stand in for it. The method is saved from the create and edit pages
  (`paymentMethod` on POST / PATCH), logged, and cleared when the PO flips to
  Self-paid; `GET /api/orders/:id` reports `cashShotRequired` beside
  `txnRequired` and `chatShotRequired`.
- **Business Account payments are a PayPal or Mercury transaction, never
  cash** (v1.403.0, RS-498).
  - **No Cash anywhere.** The *Method* toggle is gone from the Submit and
    edit pages, the phone, the hand-off dialog and the sheet. A company PO
    is PayPal, and one whose method was never set reads as PayPal, so the
    *Say how the company paid* blocker (`missingMethod`) is gone too.
  - **Refused at every door.** Create, PATCH and hand-off refuse
    `paymentMethod: 'cash'` with a 400. The exception is a PO already saved
    as cash, which keeps it: it reads *Cash — saved before cash was retired*
    with its screenshots, and its screenshot rule still applies.
  - **Website pickups.** A ram4cash pickup converts as PayPal.
  - **Search and link.** On a manager's PO page, the Cost Payment tab's
    Business Account side has the Commission tab's search, over unlinked,
    settled, outgoing PayPal and Mercury rows. Picking one asks to confirm,
    then links it to the PO as its cost, and the ledger below refreshes.
    Since v1.447.0 it is the only way to link there: the side shows no
    PayPal transaction ID box and no screenshot upload. Since v1.450.1 an id
    the purchaser typed stays in an editable box, so a wrong one can be
    corrected or cleared, and screenshots on file show read-only. The phone
    page has no search and keeps the full panel. Once a payment is linked the search hides
    and only *Bank payments* shows. A second link goes through the Payments
    page. Since v1.489.15 the search waits for the bank ledger to answer before
    it shows, and shows when the ledger could not be read. A linked payment
    that failed or was reversed stays listed but no longer hides the search;
    a pending one does. The page's link carries `sole: true`, and the link
    route then refuses with a 409 when the PO already has a live payment,
    under the PO's row lock, so two tabs cannot each link one. The Payments
    page sends no flag and still links more than one.
  - **A self-paid PO is asked about** (v1.543.0, RS-757). Linking a payment
    on Payments as the cost of a PO saved as self-paid asks *Switch the PO to
    the Business Account?*, naming the payer; yes saves it as Business-paid
    (`PATCH /api/orders/:id`), no leaves it. A self-paid PO with a live linked
    cost payment names it on its RMB Flow side with a *Switch to Business
    Account* button. Not asked for a commission, a sell order, a refund or a
    PO already Business-paid.
  - **One book per side** (v1.543.0). The Business Account side shows *Bank
    payments* only; a Business-paid PO's RMB entries (voided by the move) are
    on the RMB Flow side, read-only, under the save-first hint.
  - **A link counts as the transaction.** A linked cost payment answers the
    transaction-ID rule, so a Mercury-paid PO leaves Draft with no id typed,
    and `txnRequired` reads false. A linked PayPal row also fills the PO's id
    when it is empty, as before. Since v1.489.15 only a live payment counts: a
    link that failed or was reversed no longer answers the rule, and a
    PayPal+Mercury pair is read by its PayPal leg, as the ledger reads it.
- **`payment` is `company` or `self`, at every door** (v1.191.0): create, draft,
  PATCH and hand-off refuse anything else with a 400, and a CHECK constraint
  backs it. Every proof rule above keys on one of the two values, so a third
  string used to skip all of them.
- **A Draft with a linked bank payment can be deleted** (v1.191.0). The delete
  unlinks the payment first — it used to fail with a 500 — and leaves it free
  to auto-link to the PO it really paid for.
- **A PO cannot be submitted without a cost** (v1.148.0; $0 products can be
  confirmed since v1.426.0, below). Leaving Draft is
  refused while the order's goods cost is zero, through every door — the
  hand-off, a manager stage-jump, the carrier poll. The rule is per order,
  read off the derived `orders.total_cost`: a $0 line inside a priced lot and
  a negotiated lot price over unpriced lines both pass; other fees do not
  count. No cutoff — a cost can always be added to an old Draft — but first
  submission only (v1.149.4): a PO that already left Draft and was sent back
  by a purchaser's edit re-submits as it was accepted, through every door,
  and the manager judges the edit in the change-review dialog. Clicking In
  Transit on a $0 Draft with no submission history, on the desktop stepper
  or the phone's advance button, raises a *Can't submit yet* dialog naming
  the fix instead of opening the hand-off. Since v1.426.0 that applies only
  when there is nothing to confirm, such as a PO with no units.
- **$0 products are confirmed at submission** (v1.426.0). On first submission,
  a PO with a $0 product asks *Submit with $0 products?* on the phone and the
  desktop, listing those products, before the hand-off opens. A PO where every
  product is $0 can leave Draft only through a hand-off that sends this
  confirmation; `/advance` and a manager stage-jump still refuse it. The
  `submitted` event records `zeroCostConfirmed`. A negotiated lot price or
  earlier submission history skips the question.
- **Unit cost is required when a product line is saved** (v1.152.0). The
  shared line rule (`lib/lineRequirements.ts`) names Unit cost alongside the
  identity fields and quantity, so a blank or $0 cost is refused where the
  line is entered: the desktop drawer's Confirm (and the auto-confirm when
  the next line is added), the Submit Order blocker dialog, the phone's
  add-item form and draft sync, and the edit page's Confirm and Save. The
  edit page asks only of a line that is new or that the user touched — an
  untouched legacy $0 line does not block Save or a stage change. The
  per-order leave-Draft check above stays as the backstop, and the backend
  still accepts `unit_cost >= 0`. The phone's add-item form and draft sync
  accept a typed $0 since v1.426.0, and the desktop PO edit page's Confirm and
  Save since v1.444.2; a blank cost is still refused on both. On that
  form, Serial numbers sits directly under Part # (v1.426.0).
- **The list's Payment cell says what the bank paid and opens it** (v1.138.0).
  On the desktop PO list a manager reads `Company | $1,279` or `Self | $2,829`
  on every PO with linked payments — the ledger's net, refunds subtracted,
  failed and reversed left out — and clicking it opens the Payments page
  focused on that PO. A PO nothing is linked to keeps the plain chip, and so
  does every purchaser, since the page it opens is manager-only. On the PO
  page itself, each row of the Cost Payment tab's *Bank payments* ledger is a
  link to that transaction — the Payments page pinned to the PO with that row
  open (v1.167.0).
- **A manager is warned when the bank paid something other than the PO's
  total cost** (v1.225.0).
  - **What is compared.** The same net the Payment cell shows, against goods
    + other fees, exact to the cent. Prod had 13 of 46 linked POs off, e.g.
    $2,415 paid on a $70 PO.
  - **The warning.** An amber banner names both figures and the difference,
    with *Open Payments*. It shows in Review mode, and in the desktop PO
    page's Order status card, at any stage.
    - The PO page compares against its live cost, so a fee typed to cover the
      gap clears the warning before Save.
    - The desktop PO list puts a red circled `!` ahead of the order id of
      every such PO, so the off rows stand out without opening each one
      (v1.258.0). Hovering or focusing it opens the banner's note at once:
      both figures to the cent, the difference and *Open Payments* — the
      list's cells are whole dollars, so a cents gap is invisible without it
      (v1.258.1).
  - **Asked again at approval.** Moving a PO from before Ready to Pay into
    Ready to Pay or Done asks *Continue anyway?* first. That covers Review
    mode's Approve and the PO page's Save.
    - Cancel writes nothing.
    - Except when the same PO-page click also edits the Cost Payment section
      (paid by, method or PayPal id) (v1.227.2). Those edits can link or
      unlink a bank payment, so the page writes them first and asks against
      what the bank paid then: a newly linked payment that is off asks, and a
      corrected id that now matches doesn't. Cancel keeps the edits, leaves
      the stage and reloads with the banner up.
    - Cancel has the focus, because a label scanner ends each read with
      Enter.
  - **What it leaves alone.**
    - Person-paid POs (self-paid): their bank money is the payer's
      reimbursement plus commission.
    - POs with nothing linked.
    - Moves between Ready to Pay and Done.
    - The phone.
  - **Who sees it.** Managers only. `GET /api/orders/:id` now carries
    `linkedPaid` for them, and leaves the key out for everyone else, a
    manager previewing as purchaser included.
- **Every list holds every row in scope** (v1.199.0). The phone PO list, the
  sell-order inbox and the internal transactions walk the API's pages, as the
  desktop PO list has since v1.140.1. Until then they each stopped at the
  first 50 with no sign more existed. The sell-order status tiles come from
  `GET /api/sell-orders/stats`, so they count every order rather than the
  loaded ones. The phone Market list shows its true total, with a Load more
  button. Paging also no longer skips or repeats rows created within the same
  millisecond, such as a bank sync or an import.
- **The desktop list holds every PO in scope** (v1.140.1). It used to stop
  silently at the API's first page — the newest 50 — so older orders were
  unreachable and the stage counts, KPI cards, search and sort all ran over
  that slice. It now follows the API's pages to the end: the first page
  paints at once and older pages append behind a "Loading older orders…"
  row until the last one lands. The mobile PO list and the sell-order list
  followed in v1.199.0.
- Managers can reopen a Done PO back to Reviewing (v1.81.0), and since
  v1.132.0 also Done → Ready to Pay and Ready to Pay → Reviewing. A Draft
  sell order naming a line stopped blocking the move back to Reviewing in
  v1.138.5, since the draft still promotes against a Reviewing line. **Since
  v1.238.0 a shipped one doesn't block it either**: a line on a Shipped or
  Awaiting-payment sell order stays at Done while the rest of the PO goes back
  to Reviewing, so one shipped product no longer freezes the others. That held
  line is view-only — the PO page, its drawer, Review mode and the phone show
  it locked with the sell order named, `PATCH /api/orders` refuses a change to
  it, and the inventory editor keeps its qty and unit cost, locked up front with
  its own hint (v1.238.1) — until the sell order is Done or Closed. (A line not sold out then stays Done until the PO
  advances again.) A move to In Transit or Draft (including the purchaser-edit
  revert) is still refused by any open sell order, Draft included. The
  refusal names the sell orders involved.
- **Costs split into a goods total and other fees** (v1.43.0); a goods overflow
  can be moved into Other fees (v1.45.0). Fees amortize per line, which is what
  commission is calculated from. `orders.category` and `orders.total_cost` are
  **derived from the lines** — clients must not send `totalCost`.
- **A pinned lot price says so, and a manager can let go of it** (v1.197.0).
  When the stored goods total no longer matches the lines, the cost card on
  desktop and phone labels it "Negotiated lot price". A manager's **Follow line
  total** button resets it to the line sum, at any stage, logged as a
  total-cost change. Which totals count as pinned is the server's call: the
  page's lines show what is left, while the comparison is against what was
  bought. Judged in the browser, every partly sold PO looked negotiated.
- **Blanking a field in the PO editor clears it** (v1.197.1). It used to be
  saved as "no change", so the value came back after a Save that reported
  success. That covered brand, capacity, type, generation, class, rank, speed,
  interface, form factor, description, item type, chip #, health and RPM; the
  inventory editor had the same fix in v1.192.1. Part # and serial # keep their
  stored value when sent blank. A save that changes nothing no longer sends a
  purchaser's submitted PO back to Draft.
- **Every line is checked the same way on the way in** (v1.197.1): qty a whole
  number of at least 1 (0 allowed on an existing PO line, v1.213.0), unit cost and sell price 0 or more, health 0–100, RPM a
  whole number above 0, and text fields within a length limit. That holds for
  a new PO, the PO editor and the inventory editor alike. Negative unit costs
  and goods totals are also refused by the database.
- **A qty edit keeps the sold units sold** (v1.197.0). On a partly sold line,
  a recount in the PO editor or the inventory editor moves the purchased count
  by the same amount, so the PO's cost and the units sold stay put. The PO
  editor also refuses a qty below what committed sell orders hold, naming them
  to a manager.
- **A line already on the PO can be counted down to 0** (v1.213.0), when none
  of its units arrived: the product stays on the PO as ordered and never
  received. (Removing it no longer renumbers anything — a removed product
  leaves a gap since v1.234.0 — but a 0 keeps the record.) The PO page drawer, the Review-mode drawer and the
  phone line form on an existing order all take 0. A new line still needs at
  least 1: a new PO, *Add item*, and a line being captured on the phone. The
  inventory editor keeps 1 as its floor. For a purchaser past Draft, setting
  0 is a qty edit like any other and sends the PO back to Draft. A DDR5 line
  at 0 needs no serials. A 0-qty line costs nothing, isn't stock, and doesn't
  keep a PO from reading Sold.
- Line specs are per-category: RAM carries Part #, Chip #, Brand, Capacity,
  Generation, Type, Class, Rank and Speed; SSD/HDD carry Interface, Form
  factor, Health % and RPM; Other carries a free item type (v1.47.0); anyone may add one, but adding a
  type a manager retired leaves it retired unless a manager adds it (v1.392.1).
  Rank covers the plain JEDEC grid plus the high-density packaging codes —
  dual-die (`4DRx4`, `8DRx4`) and 3DS stacks (`2S2Rx4`, `2S4Rx4`, `4S2Rx4`),
  which a label scan now keeps instead of flattening to the plain rank
  (v1.139.0).
- **A Micron line's Chip # is the 3-letter die code** (v1.231.0, RS-209).
  - **What's stored:** the FBGA code's last three letters, VPP, TBH or CJV.
    The price list buckets Micron sticks by this code.
  - **What the chip shows:** a date/lot code above the FBGA code
    (`8KE75` / `D9VPP`). Typing, pasting or scanning both lines stores `VPP`.
  - **When it collapses:**
    - The desktop drawer and the phone form collapse the value when the field
      loses focus.
    - The server applies the same rule on every write, and a label scan
      arrives already cut. A brand change to Micron cuts the chip the line
      already holds, even when the save names only the brand (v1.238.1).
  - **Recognised by shape, not from a list:** a value ending in
    `D9`/`D8`/`C9`/`Z9` + three letters.
  - **Left as typed:** anything else, and other brands' chip numbers (only
    upper-cased).
- **RAM and SSD spec selects cascade, so a line's specs can't contradict each
  other** (v1.233.0, RS-210). One table (`shared/specCascade.ts`) drives the
  desktop drawer (new PO, PO edit, Review mode), the phone form, the RAM sheet
  scan, the inventory editor and the API.
  - **Type and Class follow each other**, and whichever was picked last wins:
    - Desktop → UDIMM.
    - Laptop → SODIMM, but only on DDR3/DDR4. On DDR5 a laptop module can be
      SODIMM or CAMM, so Class is left for you.
    - Server clears a SODIMM/CAMM.
    - RDIMM/LRDIMM → Server and SODIMM/CAMM → Laptop.
    - UDIMM → Desktop, which may still be switched to Server (ECC UDIMM).
  - **Neither list is filtered by the other.** Picking against the current
    value fixes the partner field instead, so a SODIMM + Laptop line can still
    become RDIMM in one pick.
  - **Filtered lists:**
    - CAMM is offered only on DDR5.
    - Rank follows the module, judged by Class and by Type, whichever is
      stricter (v1.237.0, RS-217):
      - UDIMM / Desktop: 1–2 ranks of x8, x16 or x32, plus the full-size
        ranks its generation sold:
        - DDR3: 1Rx4 and 2Rx4 ("AMD only" high-density modules).
        - DDR5: 4Rx8 (CQDIMM).
        - DDR4: none.
        - With no generation yet, both are offered. Picking the generation
          clears a rank that doesn't fit it.
      - SODIMM / CAMM / Laptop: 1–2 ranks of x8, x16 or x32.
      - Triple rank, 4Rx4, 4Rx16, octal, dual-die and 3DS are
        registered-only.
      - RDIMM / LRDIMM / Server: anything.
    - An SSD's form factor follows its interface:
      - SATA: 2.5", 3.5" or M.2.
      - SAS: 2.5" or 3.5"; 2.5" is filled in.
      - NVMe: anything but 3.5".
      - U.2: U.2 or 2.5".
      - 3.5" is new in v1.237.0, for HPE's LFF SAS SSDs and native 3.5"
        drives.
  - **Fixed or cleared, never left contradicting:** a value a new pick rules
    out. A label scan lands the same way, and the Class read off the label
    wins over a scanned Type.
  - **The API refuses a conflict**, but only for a rule whose own fields the
    save changes. Prod holds lines from before the rules (SODIMM + 2Rx4,
    UDIMM + Laptop), and a price edit on one still saves. Values the table
    doesn't know (legacy `type: 'DDR4'`, a bare `M.2`) restrict nothing.
- **Validation is shared between shells**, so desktop, mobile and the backend
  can't drift: all RAM spec fields required (v1.29.0); Chip # required only for
  Micron and Other, whose part numbers don't identify the module (v1.36.0);
  DDR5 lines must carry serial numbers, and once any line has serials their
  count must equal the line qty (v1.42.0); SSD lines drop health/serials and
  require brand above 800 GB (v1.76.0).
  - **A DDR3 line needs only Capacity and Type** (v1.253.0, RS-244): brand,
    class, rank, speed, chip # and part # are optional, because DDR3 trades
    by capacity and module form. The red stars follow the same rule as the
    "Still needed" list (`lib/ramRequired.ts` `ramFieldRequired`), so a star
    is always a field the save will ask for. A DDR3 line left without a part
    number is filed as `DDR3_<capacity>_<type>` (`DDR3_8GB_Server`) by the
    same synthetic-id path as a Mixed SSD: previewed in the Part # field,
    offered at Submit, applied by the API for the PO editor. Only the two
    required fields make the id, so lots filled to different depths group as
    one inventory product, and both are needed (v1.255.1): a line with one
    of them blank gets no synthetic id rather than a one-field one that
    would be a product of its own. A typed or scanned part number still
    wins. Box check matches scans by part #, so such a line is counted by
    hand.
  - **Condition is optional on every category** (v1.253.0). It never was
    enforced — the label's star was the only thing that said so.
- **Part numbers are canonical** — one part number however it was typed
  (v1.104.0) — and the submit form suggests existing ones as you type
  (v1.101.0).
- Lines carry photos (v1.54.0). Submission attachments accept receipts and
  spreadsheets (`.xlsx`, `.csv`); `.xls` and `.xlsm` stay refused (v1.34.0).
- **On a phone, every file drop box opens the OS chooser — camera, photo
  library or Files** (v1.172.2). The payment and commission screenshot boxes
  and the line-photo "+" tile used to jump straight into the rear camera, so
  a screenshot already on the phone could not be attached from it; the
  line-photo tile now also takes several library photos at once.
- The PO list hides Done orders by default with a toggle (v1.89.0); mobile
  managers see the whole org's POs (v1.88.0). The stage filter lives in the
  table toolbar as status chips (v1.39.0).
- **Warehouse and payment chips** under the desktop list's stage rail
  (v1.252.0): a Warehouse group (All, one chip per warehouse the loaded POs
  use, No warehouse when some PO has none) and a Payment group (All,
  Business, one chip per person who paid a loaded PO — since v1.317.0; All,
  Company, Self-paid before), for every role. Since v1.394.0 the Payment
  group is one dropdown, each option with its count, because a chip per payer
  outgrew the row. Each count is what that pick
  would show given every other filter — search, Done, stage, Sold and the
  other group; the active chip clicked again clears its group. The filter is
  client-side, so the table swaps in place with no refetch, and the picks
  persist across the open-PO → back round-trip. A remembered warehouse
  that the current scope has no PO in (after a category or role switch)
  reads as All rather than leaving the table empty, and comes back with
  the scope that has it (v1.255.1). The phone list has no equivalent.
- **Archiving a PO takes its goods out of stock** (v1.137.0). Archive still
  hides the order from the default list and is still reversible, but it now
  also moves every non-Sold line to the `Archived` line status, which drops
  it out of the inventory screens, the sellable picker and the MCP search the
  same way Sold does. Since v1.138.2 the
  order's archived flag itself keeps its non-Sold lines out of all of those,
  and out of sell orders and transfers, whatever status a line holds —
  the pre-release backfill is finished by migration 0124, which pulls such
  lines off open sell orders the way the archive dialog does. Unarchive
  restores each line to the status it held. If a line sits on an open sell order
  (Draft, Packing, Shipped or Awaiting payment) the archive dialog names the sell
  orders and lines and asks whether to remove them from those sell orders
  first; the removal is audited on the sell order and is not undone by
  unarchiving. A sell line held at 0 holds nothing, so it is neither named
  nor removed, nor counted in the sell order's line count (v1.220.2): it stays,
  with its #, pointing at the archived lot. That question, and the removal, are the manager's: a
  purchaser who owns the PO gets a plain refusal naming no sell orders
  (v1.137.1). A line out on a pending transfer refuses the archive; one that
  was already out when the PO was archived (migration 0122's case) joins the
  archive on receive or discard, with the audit row unarchive reads, rather
  than landing at a stock status behind the flag (v1.138.4). An
  archived PO is frozen — edits, stage moves, delete and inventory line edits
  (Sold lines included) all refuse until it is unarchived — and both edit
  shells render it locked and say so. Inventory ▸ Data leaves archived goods
  out of every figure.
- **Removing a PO line is refused while an open, non-archived sell order
  names it** (v1.145.2), and the refusal names the sell orders. Open means
  Draft, Packing, Shipped or Awaiting payment — the same set the archive dialog
  above uses. A Closed, Done or archived sell order lets the line go: it
  keeps its own line as the snapshot it already carried (label, part number,
  qty, price) with the link to the source cleared. Until v1.144.1 the
  refusal was the database foreign key itself, so every sell order that had
  ever named the line blocked and the message named nothing; v1.144.1
  exempted archived sell orders only, so closing one did not help despite
  the dialog saying it would. A sale whose source line is gone drops out of
  the cost-based dashboard figures. A sell line held at 0 doesn't block
  either (v1.220.2): it becomes a hand-typed line, no longer capped by a
  lot's stock — and, as a different product now, it takes a hand-typed
  line's place and # in the packing-list order (v1.220.3).
- **Every change is audited**, drafts included (v1.33.0), and each timeline
  opens with an "Order created" entry.
- Excel export carries the category's full spec set per line, one tab per
  category (v1.40.0). There is no PDF invoice — it was removed in v1.40.0
  because it had fallen behind the spreadsheet.
- **Both desktop PO pages hold together in a narrow window** (v1.134.0).
  Under 1100px the list's toolbar wraps inside its card with the search box
  giving up width first, the KPI tiles stay in one row while four fit, and
  The edit page is one column at every width since v1.160.0 — items, status,
  tabs, footer — so under 1100px only the details change: the item table
  scrolls inside its card, the editable fee's inputs drop under their label,
  the tab fields go two-up, the stage panel stacks its two boxes, and the
  status stepper keeps every stage as a numbered dot and names only the
  current one (each dot names itself on hover). The order ID never wraps at
  any width, and the Notes box stays inside its card at every width (it used
  to overhang at 1400px).

## Actions

**Actions** (`#/actions`, v1.468.0, RS-596) is the team's shared kanban of
things to do, for both roles. Everyone sees every card and can create one,
move it, comment on it and assign it to any active employee who can open the
board: not the eBay operator, who is kept to the eBay desk (v1.492.3, RS-654;
a card that already names one keeps them and stays editable). Only the card's
creator or a manager can remove it; removal hides the card and keeps its
history.

- **Columns** are fixed: To do, In progress, Blocked, Done. A card is dragged
  between them (with a mouse from anywhere on the card; with a finger or pen
  by its grip, so an iPad can still scroll the board) or moved with the
  select on the card or in its drawer. New cards go on top of their column.
  Done cards stay on the board for 14 days after they are finished, then move
  to **Archive**.
- **A card** has a title, details, a priority (a high one gets an amber edge),
  an optional due date (red once overdue, "Today" on the day), an assignee and
  comments. Assigning someone else leaves them an in-app notification. The
  sidebar shows how many open cards are assigned to the viewer.
- **Linked record.** A card can be about one purchase order, sell order,
  after-sales case, client, web submission or inventory lot, picked by number
  or name. The card shows the record's number and live status, and the drawer
  links to it. What a purchaser sees follows the record's own rules: their
  own POs and clients show status and a link; anything else shows only its
  number, and a client shows as "Client" with no name. Only a record the
  viewer could open can be linked. A card whose record is deleted keeps its
  number, struck through.
- **Filters:** everyone, mine, unassigned or one person (remembered per user),
  and a search over title, number and linked record. The board re-reads every
  minute and when the tab comes back, without undoing a drag in progress.
  A move the server refuses puts back only that card and re-reads the board,
  and a card created for or reassigned to someone outside the filter leaves
  the view (v1.492.3, RS-654).
- **On the records themselves** (v1.470.0). A purchase order has an
  **Actions** tab, counting its open cards; a sell order, an after-sales case,
  a website lead, a client and an inventory lot each have an Actions panel.
  The panel lists the record's cards (open first), opens one in place (from a
  client, on the board), and starts a new card already linked to the record.
- **Home** has a **My actions** card for both roles: the viewer's open cards,
  overdue and soonest due first (v1.470.0).
- **On the phone** (v1.471.0) Home lists My actions and a PO has an Actions
  fold. A card opens in a sheet to change its column or assignee and to read
  or add comments; a linked PO opens from it. New action adds a card (from
  Home, assigned to the viewer; from a PO, linked to it). No board or dragging.
- Card titles and comments are free text on a shared board: anything typed
  there is visible to every employee, whatever the linked record's access.

## Clients (the people we buy from)

- **Add and Edit check the name in the form** (v1.539.0, RS-743): an
  empty name is marked on the field with *A name is required.*, not in a
  blocking dialog. Counts read right in the singular (*1 person you buy
  from*, *1 PO*, *1 unit*), and the buttons use the design system's
  `btn primary` / `sm` / `ghost`.
- **A client link opens that client** (v1.258.7): `/#/clients/<id>` drives
  the drawer, a row click writes the id to the URL and closing returns to
  the list, so a copied link and Back/Forward land on the same client.
- **The list filters and counts the whole book, then pages it** (v1.258.5).
  Follow-up and health were applied after a 200-row cap, so a book whose
  "soon" clients all sat past the cap showed none and counted none.
  `GET /api/suppliers?limit=&offset=` answers `nextOffset`; the Clients page
  walks the pages. A box from a non-Latin seller lands on the right client:
  package → PO matches the seller on the same name key every other client
  lookup uses, where it had read every all-Chinese name as the same.
- **Clients named in other scripts no longer collide** (v1.198.3). A name's
  key kept only A–Z and 0–9, so every Chinese or Vietnamese name keyed as
  empty. A second such client at the same zip was refused, and every
  non-Latin package seller "matched" every non-Latin client. Such names now
  key on their own text; Latin names key exactly as before. Since v1.200.1
  that covers any name with a non-ASCII character: a mixed name kept only its
  Latin part, so 'Đức' keyed as 'C' and '王 RAM' and '李 RAM' as one client.
- **A purchaser's client card counts their own POs** (v1.198.0). Spend, PO
  count, rhythm, gap and the items list cover only the POs the purchaser
  owns, where they used to sum every colleague's POs onto the purchaser's
  own client. The tier stays company-wide, because it ranks business value.
  A client's items list counts what was bought, not what is left.

Purchase orders had no counterparty until v1.108.0 — who we bought from
survived only as free text on `shipments.from_name`, `packages.seller_name` and
a blob in `orders.notes`, which is why payment reconciliation fuzzy-matches
strings. Now `suppliers` (**Clients** in the UI; 供货商, because 客户 is already
the sell-side customers) carries an owner, structured preferences, a contact
log and `orders.supplier_id`.

- **Standing is stored; tier, health and the follow-up date are derived** per
  read from order history — the same discipline `orders.category` and
  `total_cost` follow, because a stored status goes stale (v1.108.0).
- **Each client is judged against their own rhythm**: silent past twice the
  median gap between their POs is "gone quiet", past four times is "lost
  touch". A weekly seller quiet for three weeks is in trouble; a twice-a-year
  seller quiet for three weeks is fine (v1.108.0).
- Desktop page at `/clients`, both roles, opening on **Needs a call** rather
  than everything. No system vocabulary reaches the screen — tier A/B/C shows
  as Top seller / Regular / Occasional, health as On track / Gone quiet / Lost
  touch, a prospect as a New lead; the mapping lives in `lib/clients.ts`
  (v1.108.0).
- The **rhythm strip** draws each PO as a mark across a year, with the silence
  since the last one as a bar that goes amber past twice their own gap.
- **Logging a call is two taps and no typing**, and schedules the next one from
  the client's tier cadence — doing nothing is the correct action. A logging
  flow that costs more produces calls nobody logs, and a follow-up list that
  lies.
- Tracking a package **creates nothing**; sellers surface in a suggestion
  rail, which counts purchase orders rather than parcels — `packages` is one
  row per box, so a PO shipped in three cartons is one PO, not three
  (v1.114.1; the prepaid-label source of suggestions went with the label flow
  in v1.157.0).
- Attributing a PO to a client is bookkeeping, not a material edit: it is
  audited but does **not** bounce a submitted PO back to Draft. The client must
  be one of yours — a purchaser cannot attach a PO to someone else's book, and a
  client's name is scoped to the reader, so a book handed to another purchaser
  stops appearing on the previous owner's orders (v1.114.1).
- **Changing a client's owner goes through one endpoint only.** A handover has
  to leave a trace on the same timeline as the calls, so it is a reassign, never
  a field edit (v1.114.1).

## Leads (Reddit sellers)

Leads has one child per source. **Leads ▸ Website** (managers only, v1.436.0)
is the inbox for the public website forms, described with the public forms
further down. Clicking Leads opens Reddit. The closed row's badge adds up both
sources.

The seller product that was first called Leads ▸ Facebook, and the Fleet
worker page's **Facebook seller** card, are gone (v1.454.0, RS-581). A fleet
account only searches. The owner's Marketplace chats go through the chat hub
below, which uses no fleet account.

**Facebook chat hub** (`/api/fb-chat`, v1.451.0, RS-578) relays the owner's
own Marketplace chats to Telegram. Its page is **Leads ▸ Facebook**
(`#/leads/facebook`, managers only, desktop only, v1.456.0, RS-583), with
three tabs. It replaced Settings ▸ Chat bridge (v1.453.0), which is removed.
The sidebar row shows the number of unread chats.

- **Chats tab.** The left column lists chats, newest activity first. It can
  be narrowed to one account, searched by buyer, listing or message text, and
  filtered to Unread or Not sent. The open chat is in the middle. The right
  column has the buyer's rating, location and join year, the listing, a link
  to the chat's Telegram topic, and the same buyer's chats on our other
  accounts. The details column drops on a narrow window. Each outbound
  message says where it was typed (Facebook, Telegram or the ERP) and, for
  the ERP, who typed it.
- **Replying in the ERP.** A text reply typed in the open chat (2000
  characters at most, with up to 10 photos) goes through the same outbox as a Telegram
  reply and is posted into the chat's topic as `↩️ <first name> (ERP): …`. It
  is queued whatever the account's state and goes out when the account's
  extension next claims. The bubble shows queued, typing, sent or not sent. A
  failed reply has Retry on its bubble. One marked uncertain may already be on
  Facebook, so its button is worded to say the buyer could get it twice. In
  the topic, a failed or uncertain ERP reply gets one line saying
  so, and one more if it is sent after all.
- **Unread is shared by the team.** A chat is unread while the buyer's
  message is the newest thing nobody has opened or answered, in the ERP or in
  Telegram. Opening a chat marks it read for everyone, and "Mark as unread"
  puts the mark back. There is no per-user read state.
- **Accounts tab.** Each extension waiting to connect is a card with its
  pairing code, Chrome profile, Facebook user, browser, address and version.
  Approve takes a name and an optional "start with sending paused"; Deny
  refuses it. When the request's Facebook user is already an account the card
  offers Reconnect, which moves the account to the new Chrome and keeps the
  chats. When another approved Chrome is relaying that account, approving
  would disconnect it, and anyone can send a request that names a Facebook
  user. So since v1.491.3 such a card hides the pairing code, names the Chrome
  it would replace, and its button reads **Replace**: the manager ticks the
  box and types the code shown on the options page of the Chrome being
  connected. The server refuses the approval without it
  (`409 takeover_required`), with a wrong code (`400 wrong_code`), or when
  the request no longer says what the manager saw (`409 device_changed`).
  Each replacement is recorded as a `device_takeover` event and announced in
  the hub's Telegram group. An account nobody approved is relaying still
  reconnects with one click. Below is one row per Facebook account with a
  number, its status (running, paused, needs login, checkpoint, limited by
  Facebook (v1.465.0), or not
  checking in after three missed settings checks and at least five minutes),
  replies waiting, last sync, extension version, whether it has picked up the
  current settings, and the Chrome that relays it. A row can be renamed,
  paused or resumed, and its Chrome disconnected, which revokes the device
  and keeps the chats. A name given here stays when the extension next
  reports its own profile name. An approved account appears at its first
  check-in.
- **Settings tab.** See *Settings from the ERP* below.
- **Only what the server knows.** The page does not show whether the bridge
  is switched off in a Chrome, the extension's log or its last error. Those
  stay in the extension.

- **Who sends.** A Chrome extension in each of the owner's browser profiles
  (`facebook_messager_extenion/` in the workspace, its own repo), one Facebook
  account per profile. Nothing is typed into the extension (v1.455.0, RS-582):
  its build carries the ERP address, it enrolls itself through the open
  `POST /api/fb-chat/enroll`, and it waits, showing a pairing code, until a
  manager approves it on Leads ▸ Facebook ▸ Accounts (v1.456.0), where the same
  code is listed with the profile name, Facebook user, version and address.
  Deny or Disconnect stops it. Enrollment is limited to 5 an hour and 5 waiting
  per address and 100 waiting in all; a request whose extension has not asked
  about it in an hour is forgotten, and the extension enrolls again (v1.457.1).
  A Chrome may push only for an account no other approved Chrome relays; the
  account moves once that one is disconnected (v1.457.1). Approvals
  on dev survive the nightly copy from prod. An extension set up before this
  with a `fbchat:write` service client from Settings ▸ Connectors keeps
  working.
- **Topics.** The first time an account's conversation is pushed, the bot
  opens a forum topic in the configured group named `<buyer> · <location>`
  (`<buyer>` until a location is known, renamed when one arrives). It opens
  with the buyer's rating, location, join year, the listing and which account
  the chat is on, then the conversation so far with Facebook's time on each
  line (v1.451.1). A conversation has no address on Facebook, so none is linked.
- **Messages.** Each later buyer message is posted to its topic once, as
  `👤 <buyer>: …` (v1.453.3). A reply typed on Facebook directly appears as
  `↩️ You: …`.
- **Photos** (v1.460.0, RS-589). The extension (0.4.0 and later) uploads
  each bubble photo to `POST /api/fb-chat/push/media`, and the hub keeps one
  copy per photo (`fb_chat_media`, R2). For an older extension that sends
  only Facebook's signed links, the hub fetches the photo itself from
  `*.fbcdn.net` right after the sync. The Chats tab shows stored photos as
  thumbnails with a larger view on click, through `GET /api/fb-chat/media/:id`
  (managers only); a photo never stored keeps the grey "Photo" box. Telegram
  gets the photo itself, alone or as an album captioned with the message, and
  a history breaks at each message with photos. A photo Telegram refuses goes
  as its link or as the text line. Photos can be sent to Facebook too
  (v1.461.0, RS-590): a photo, a JPEG/PNG/WebP file or an album posted in a
  topic becomes one reply with its caption, and the Chats composer attaches
  photos by button, paste or drop. The extension (0.5.0 and later, with
  "Allow access to file URLs" on) downloads them from
  `GET /api/fb-chat/push/media/:id`, attaches them through the debugger and
  reports the reply failed if it cannot attach, before anything is sent. A
  photo reply waits, with the replies after it in that chat, until such an
  extension claims. WebP photos are kept as JPEG (v1.462.1). The Accounts tab
  marks an account whose extension cannot attach photos "No photo replies",
  and the composer says a photo reply will wait for it.
- **Replies.** Text typed in a topic is queued for the extension of the account
  that owns the conversation, which types it into Facebook. The bot reacts 👍
  when the extension reports it sent, and says so in the topic when it failed
  or could not be confirmed. A reply never reported is marked uncertain after
  five minutes and is not sent again. A line starting with `/` is a note and
  goes nowhere. *Who may reply* on Settings ▸ Telegram limits who may reply. In account
  mode a reply may also be typed from the hub's own Telegram account, on a phone
  signed in to it (v1.453.3): the hub tells its own posts apart by the ids and
  texts it sent. A message from that account dated before the hub's session
  started is taken as a post and not relayed.
- **Alerts.** A login or checkpoint page on an account posts one warning in
  General, and one more when the account is back. So does a warning on the
  page that Facebook is limiting the account ("temporarily blocked", "going
  too fast", a security check): the extension (0.6.0+) then pauses for the
  **Pause after a warning** hours, and the alert says when it ends (v1.465.0).
- **Data.** Every message, buyer profile (rating, rating count, location, join
  year), send attempt and account event is kept in the `fb_chat_*` tables for
  analysis. Each message records where it was typed (`facebook`, `telegram`
  or `erp`) and, for the ERP, which user (v1.456.0). Managers read them on
  Leads ▸ Facebook through `/api/fb-chat/accounts`, `/threads` and
  `/threads/:id/messages`.
- **Settings from the ERP** (v1.453.0, RS-579). An extension's options page
  holds only the profile's name and the on/off switch. It asks `POST /api/fb-chat/push/config` for everything else
  as soon as it can reach the ERP, bridge on or off, then about once a minute.
  Leads ▸ Facebook ▸ Settings (managers) sets each value for every account or
  for one account, and one account's own value wins until it is reset. The
  page groups them (v1.456.0) as Sending (paused, time between replies, typing
  pace), Reading the inbox (the inbox refresh window as one range, quiet chat
  wait) and Advanced (the settings check, closed by default), and a card shows
  whether Telegram is connected and how many topics exist. The settings are
  not a fixed list: each extension reports the fields it understands (key,
  type, default, bounds, label), and a field the page has no group for is
  shown and editable under Advanced. A value that does not fit a reported field is refused. A key no
  extension reports yet is accepted and kept, and an extension that does not
  know a key ignores it. The Accounts tab lists each account with its extension version
  and whether it has picked up the latest settings yet. The first settings are
  Paused, Time between replies, Typing pace, Quiet thread wait, Buyer profile
  refresh, the inbox reload window and the Settings check interval itself.
  Paused stops claiming and typing replies; queued replies wait in the ERP.
- **Setup.** From v1.492.0 (RS-660) a manager sets it on Leads ▸ Facebook ▸
  Settings ▸ Telegram: the group id, where website lead alerts go, who may
  reply, and either a bot token or, from v1.452.0, an ordinary Telegram
  account (api_id, api_hash and a session made with
  `apps/backend/scripts/telegram-session.ts`). Secrets are stored sealed and
  the page shows only their last four characters. A save applies within 15
  seconds with no deploy: a new group, account or token reconnects, and a new
  lead chat or reply list applies to the running connection. On a new group,
  replies are read from its newest message and each thread opens a new topic
  there (v1.501.0). From v1.511.4 (RS-693) api_id takes digits only, so a typo
  is refused instead of clearing the stored account, and a switch from the
  account to the bot, or to another group, starts the bot from the newest
  message: nothing posted before the switch is typed to buyers. **Send a test
  message** posts to the group and the lead chat and says which worked. A bot
  token is checked with Telegram before it is stored; a session is not, since
  checking it is a second sign-in. The old `FB_CHAT_TELEGRAM_*` and
  `WEB_LEAD_TELEGRAM_CHAT_ID` variables are copied in once on production and
  not read after that, and the nightly prod→dev copy empties the setup. The
  account wins when both are set. Either must be an admin of the group with
  *Manage topics*, and the group must have Topics on. An account must be one
  nobody types in, since its own messages are taken for the hub's posts, and
  only one backend instance signs it in at a time. With nothing set the
  chats are stored and Telegram is not called.
- **One ERP, and a state that is true.** From v1.489.16 (RS-628) the hub refuses
  to start outside the production environment, or on a copy of prod's
  database, unless `FB_CHAT_TELEGRAM_ALLOW_NONPROD=1` is set on that backend: two ERPs signed in with
  one session get it revoked for both. The one-time import of the old
  `FB_CHAT_TELEGRAM_*` variables never runs on a copy of prod, override or not
  (v1.501.2). When Telegram ends the session the hub
  stops instead of retrying, tells managers once in the app, and the uptime
  monitor posts to ERP · Uptime once a day. Settings ▸ Telegram shows
  Connected, Connecting, Standby, Signed out (with the reason and what to do)
  or Off; `/api/health` carries the same state as `providers.fbChatTelegram`.
  From v1.501.2 three failed passes in a row (the hub removed from the group,
  say) show as Connecting with the last error, until a pass goes through. The
  account also skips messages sent by bots, and its reply cursor starts over
  when the hub comes back from running as the bot, so the bot's posts are
  never sent to buyers.
- **Alerts.** Account alerts (an account needs login, was limited, a Chrome
  was replaced) go to the group's General topic, and website lead alerts to
  the lead chat when one is set. Since v1.494.1 the two are queued separately
  and sent without link previews. An alert Telegram refuses for what it says
  (too long, say) is tried again after 1, 5, 30 and 120 minutes, then set
  aside with an in-app notification to managers, so it holds up neither the
  chat mirror nor the alerts behind it. A chat that refuses the hub, a rate
  limit or an outage is not counted against an alert: the queue waits, as
  before.

**Leads ▸ Reddit** (`#/leads/reddit`, v1.392.0, RS-477) is a pool of sellers to
buy from. They are found in the swap subreddits' public trade records: u/LabB0T
on r/homelabsales and u/hwsbot on r/hardwareswap log every confirmed sale
and buy. Purchasers claim a seller and work it as a sales pipeline. The page
uses Monitors ▸ Facebook's layout: icon tabs with counts, and a line under them
saying what the tab is for.

- **Pool** lists every unclaimed seller, most confirmed sales first. Each row
  shows the deal record the way the bots write it (`289 Sale | 4 Buy`), the
  last deal and what they sold lately. **Claim** moves the seller to the
  claimer's My leads, and everyone else then sees it as claimed. When two
  purchasers claim at once, the second gets a warning (409 `rlTakenElsewhere`).
  There is no claim limit. A seller who asked not to be contacted is not in
  the Pool, and claiming one answers 409 `rlOptedOut` (v1.473.0, RS-602).
  The list shows 50 sellers at a time and reveals
  the next 50 as you scroll to its foot (v1.393.0); **Show 50 more** does the
  same by hand.
- **My leads** is the claimer's queue: Claimed → DM sent → Replied →
  Negotiating → Deal made, or closed as No stock now / Not interested. It is
  ordered by urgency: follow-ups that are due, then sellers still waiting for a
  first DM, then open talks, then closed. A List view shows the stage, next step
  and the seller's last reply; a Board view shows a column per stage. The
  choice is the `leads.view` preference. The sidebar badge counts leads needing
  a first DM or a due follow-up.
- **The lead panel** runs the workflow for one seller:
  - a stage bar, and the next step spelled out;
  - a DM writer with Bulk inventory, Specific item and Follow-up templates,
    filled in from the seller's record. The first-contact templates end with
    an opt-out line. **Copy & open chat** copies the message and opens a
    Reddit Chat with the seller, where the purchaser pastes it and presses
    Send; Reddit's old message page, which fills the message in, is still
    offered under it (v1.473.0, RS-602). The ERP never sends a message
    itself: Reddit's developer terms need written approval for business use
    of its API, and private messages are now Chat, which has no API. Before a
    first message to a seller with a tracked sale post, the writer asks for a
    comment on that post first, as both swap subreddits expect. Confirming
    "sent" marks the DM sent and sets a follow-up 3 days out;
  - **a daily cap on first messages** (v1.473.0, RS-602): a purchaser can
    mark at most 15 first messages sent per day, counted from the ledger. The
    writer shows "7 of 15 first messages sent today", and the 16th answers
    429 `rlDailyCap`. Follow-ups are not counted. A burst of identical cold
    DMs is what gets a Reddit account flagged. Since v1.495.0 (RS-631) the
    cap holds when two tabs send at once: one purchaser's sends are taken
    one at a time;
  - logging the seller's reply, which clears the follow-up;
  - setting the next follow-up (Tomorrow, In 3 days, Next week or a date);
  - closing the lead (Deal made; No stock now, which comes back in 30 days;
    Not interested; Asked not to be contacted), reopening it, and releasing
    the seller. **Asked not to be contacted** (v1.473.0, RS-602) sticks to
    the seller through release and re-import. Nobody can claim, message or
    re-stage them, and only a manager can claim one and lift it, which the
    history records. Since v1.495.0 (RS-631) a manager's claim leaves the
    seller closed as *Asked not to be contacted* and off the sidebar badge
    until the manager reopens them; before, the claim alone read as open;
  - the lead's history, read from an append-only ledger.
- **Buyer network** lists the top 50 buyers. Picking one, say u/Frank202312,
  shows a tree of every seller they bought from, biggest sellers first. Each
  node shows the seller's record, whether they are available and **Claim**;
  under it are the trades between the two, each linking to the bot's
  confirmation comment. "Only unclaimed sellers" and "Claim the top 5
  unclaimed" pull a big buyer's suppliers into the queue.
- **Team** (managers) has a board per purchaser: claimed, stale (claimed over
  48 h ago with no DM), follow-ups due, DM sent with the contact rate,
  replied, negotiating and deals. Below it is every claim, stale first, each
  with **Release**.
- **Import** (managers) takes the harvest file. The JSON carries sellers, top
  buyers and their trades; the sellers CSV carries sellers only. Re-importing
  updates counts and items and keeps every claim, stage and history. The
  harvest itself is a hand-run script that reads the bots' monthly
  confirmed-trade threads, so its counts are a floor, not a total.

## Inventory

There is **no inventory table**. Stock is `order_lines` whose PO is Done or In
Transit. A line counted down to 0 stays on its PO but is never stock: the list,
the export, the grouped view and Inventory ▸ Data leave it out (v1.213.0). A PO whose every line has sold carries
the Sold flag beside its stage (v1.246.0); nothing about its lines changes. Lines of an archived PO sit at the
`Archived` status and are out of every stock view until the PO is unarchived
(v1.137.0); like Sold, they are reachable through an explicit status filter.

- **In-transit lots count at a warehouse only once they are there**
  (v1.537.0, RS-745). A transfer stamps the destination on a lot as it
  leaves, and a PO line In Transit already names its warehouse, but neither is
  on that shelf yet. The warehouse pills and the warehouse filter leave In
  Transit lots out; each pill shows "+N inbound" for the products on their way,
  and the product row says "in transit to DAL". They count once received.
- **A denser stock table** (v1.537.0, RS-745). Product name and spec sit on
  two short lines, the part # stays on one, a short code shows only when a lot
  recorded one, and the counts read "1 lot · 1 PO". The cost column is *Unit
  cost*; *Total cost* (off by default) and *Margin* (sell price against the
  average unit cost) are in the Columns menu.
- **Print a lot's label from stock** (v1.537.0, RS-745): a printer button on
  each lot in the expanded product and *Print label* on the item page print
  the same label Review mode prints for a checked product (PO-x #n, part #,
  spec, units), to the label printer when it is connected, else the print
  dialog. Lots are named PO-x #n on the item page and in the quick view, not
  by their uuid.
- **Free stock reads the same as the take dialog** (v1.542.0, RS-756). A
  product's quantity breakdown counts units committed sell orders and live
  eBay listings hold as "N held by orders", not as in stock or reviewing, and
  each lot shows its own held count, so the row agrees with the free figure
  *Create sell order* offers. When stock drops between opening the take dialog
  and saving it (sold, counted down, moved out of stock), the dialog marks the
  line with what is left ("Only 2 left in stock now", "No longer in stock")
  instead of the server's message. The quick view, the item page and the take
  dialog say nothing about a short code that isn't recorded.
- **Two lots of one PO line read apart** (v1.542.0, RS-756). A partial
  transfer receive leaves two lots that both carried "PO-x #1"; in the
  expanded product they read "#1a" (the older) and "#1b".
- **The Product column stays put** (v1.542.0, RS-756):
  scrolled sideways, the grouped table keeps the chevron, checkbox and product
  name pinned. A product's lots take their natural width, so the pinned
  Actions sit after Status instead of over it.

- **Found stock: units the lot didn't count go in at $0** (v1.517.0, RS-715).
  When the shelf holds more of a product than its lot says, usually a PO box
  undercounted at review, a manager adds the extra as found units.
  - **Where.** On the lot editor, *Add found units*. On a sell order, typing
    a lot line's qty above what the lot has free opens *Add found units?* to
    confirm (below).
  - **A note is required.** It is kept on the lot, in the lot's history, in
    the PO's activity log and, from a sell order, in the order's History.
  - **The found lot.** The units go into a sibling lot of the same product on
    the same PO, at the same #, with a unit cost of $0. A second find on the
    lot adds to its found lot while that is still at the PO's stage; once it
    has sold out or is held, the find starts a fresh found lot (v1.517.1).
    On a sell order the line's cap counts the found lot's own free units, so
    units already found aren't asked for again. The lot is never raised itself: one lot has one unit cost,
    and raising its qty would book units nobody paid for.
  - **Never twice.** The units are stock at once, before the sell order is
    saved. Its editor therefore also counts units on the product's found lots
    that the order has no line for, and takes those first. A find sent from a
    page that doesn't know of them (a retry, another tab) is refused, and the
    page uses the units already there (v1.529.1).
  - **The PO is untouched.** Its goods total, projected profit, commission,
    realized profit and the purchaser's dashboard and contribution figures
    count what was bought and leave found lots out. The PO page shows them
    as a *Found +N* chip on the product. Because no cost moves, a find works
    on a Ready to Pay or Done PO too, where a qty edit is refused.
  - **The rest is ordinary stock.** Found units are sellable, move with the
    PO's stage and archive, transfer and sell like any lot, at $0 cost, so
    their sale shows its full margin. A found lot's unit cost can't be
    changed. `POST /api/inventory/:id/found` (managers; `qty`, `note`,
    optional `sellOrderId`; returns the found lot's free qty as `foundFree`
    and all of the product's as `foundLots`). `knownFree`, the free found units
    the page shows, makes it answer 409 `found_changed` when they differ.
  - **Removing the source.** Removing a PO line also checks its found lots
    for open sell orders and live listings, and logs their removal;
    discarding a transfer moves its found lots back with the units
    (v1.517.1).

- **Inventory ▸ Data states what the stock on hand cost** (v1.496.0, RS-665).
  On desktop the sidebar's Inventory entry folds out, for managers, into
  **Stock**, the list, and **Data** (`/inventory/data`) (a sidebar subpage
  since v1.497.0, RS-666; a tab before).
  - The headline is the cost of the stock on hand to the cent: units on hand ×
    unit cost. A PO's negotiated lot price is not spread over its lines.
  - On hand is narrower than the Stock page's quantity. Units on a sell order
    that is Shipped or Awaiting payment have been sold, but the lot's quantity
    only drops at Done; this page takes them off every figure and states them
    once as *Sold, not closed out*. Units on an eBay listing are still stock.
    Sold and archived lots cannot be reached from the page.
    Filtering to an archived warehouse (from its row in the breakdown) shows
    it in the Warehouse select as *<name> (archived)* (v1.511.6).
  - Beside the total: cost and units on the shelf (Reviewing, Done) and on the
    way in (Draft, In Transit), and the average age in days since the PO,
    weighted by cost.
  - *Where the cost sits*: one bar of the whole total cut by category,
    warehouse, status, brand, condition, purchaser or PO (five named, the rest
    folded into one segment), over a table with each group's lots, units, cost,
    share, average unit cost, average age, expected sell and margin. It lists
    the top 200 rows and says when there are more; the total row is always the
    whole. A category, warehouse, status or purchaser row narrows the page to
    it, and a PO row opens the PO.
  - *How long it has sat*: cost by days since the PO (0–30, 31–60, 61–90,
    91–180, over 180). A row filters the page to its bucket; the chart keeps
    every bucket while one is chosen.
  - *What it should fetch*: cost against expected sell over the priced units
    only, with projected profit and margin (profit ÷ sell). It says how much
    cost has no sell price, and how many units have a $0 unit cost.
  - *Largest lots*: the eight lots holding the most money, with their share
    and age, linked to the lot and its PO.
  - Filters: category, warehouse, status, purchaser, age, and the list's
    search box. The warehouse filter, and the *Not recorded* warehouse row,
    can pick the stock with no warehouse on its line or PO (`warehouse=__none__`,
    v1.501.2).
  - `GET /api/inventory/data` (manager-only) takes the list's parameters plus
    `purchaser`, `age` and `groupBy`.
  - It replaced the stock snapshot that was Analysis ▸ Inventory, removed in
    v1.498.0 (RS-667) with `GET /api/inventory/analysis`. That page's two old
    addresses, `/analysis/inventory` and `/inventory/analysis`, open Data.
- Flat and grouped views. Grouped is what goes outward to vendors and buyers,
  so it carries no cost, sell price or submitter (v1.51.0); flat keeps them for
  internal use.
- **RAM carries a market short code** (v1.347.0): Samsung's three characters
  before the part number's dash (`M393A2G40DB0-CPB0Q` → `DB0`), SK Hynix's
  die/package segment (`HMA42GR7MFR4N-TF` → `MFR`), or Micron's recorded
  three-letter chip die (`D9VPP` → `VPP`). Recognized separator-free spellings
  read the same. A Micron lot with no recognizable chip stays *Not recorded*;
  its module number alone does not prove a die. Unsupported part schemes,
  including Hynix HMC DDR5, have no short code.
  - **Kingston and other module brands take the die from Chip #** (v1.407.0,
    RS-503). A Micron FBGA code (`8DE75 D9VPP`, `MICRON-0ZE75D9WFL` → `VPP`,
    `WFL`), a full Hynix marking (`SK-H5ANAG8NCJRXNC240VS` → `CJR`) or a bare
    die code (`CB1`, `SAMSUNG CB1`, `SK-CJR`) all count. These stay *Not
    recorded*: placeholders (`NA`, `OTHER`, `SHELL`), Samsung `K4A…` markings,
    which name only the revision, and Hynix markings cut before the package
    letter (`H5ANAG8NCJ`). On the vendor bid sheet, such lots now group by
    Brand + Short code + spec like the three chip makers' own sticks.
  - Desktop and phone RAM forms show it live from Brand, Part # and Chip #.
    The inventory RAM editor also offers Chip #, so existing stock can gain a
    missing code, normalized on save and recorded in its audit log.
  - Inventory, Quick View, the sell-order builder, picker and order lines
    show it. A product group lists its distinct codes and any unknown member;
    its lots keep their own. Warehouse scope applies to the shown codes too.
  - Inventory exports, PO workbooks and vendor bid sheets include **Short
    code**. Short codes are calculated from current data. Inventory grouping
    and market-price identity stay unchanged; the vendor bid sheet uses the
    short-code grouping described below.
- **The grouped view groups RAM by module family** (v1.244.0). Part numbers
  that differ only in the maker's trailing packaging or marking code
  (`M393A2K43BB1-CTD` / `-CTD7Q` / `-CTDQ`, Micron `-2G1A2II` / `-2G1A2KJ`)
  are one product, shown as `M393A2K43BB1-CTD*`. Hovering lists the member
  part numbers, and the lots table adds a Part # column. A dashed tail
  (`HMA82GR7CJR8N-VK-TF`) groups with its dash-free spelling (v1.247.1). Lots
  picked in the grouped view carry their own part number into a sell order
  or Quick View, never the family's `…*` (v1.247.1), and their own spec too,
  never the group head's (v1.374.1). Module form, dies,
  organisation and speed still separate products, so RDIMM `M393…` and ECC
  UDIMM `M391…` are two. Samsung, SK Hynix DDR3/4 and Micron are read; other
  part numbers group by exact canonical part number as before. The export
  groups the same way.
- **DDR5 RAM groups by spec, not part number** (v1.254.0). A DDR5 lot keys
  on Brand + Type + Capacity + Rank + Speed + Class — what a DDR5 buyer asks
  for — so part number and chip # never split a product, and a lot with no
  part number joins the group its spec names. A lot with one of the six
  blank is its own product. A group whose lots carry different part numbers
  shows no single number in its Part # cell, just the "N part numbers" line
  with the members on hover (the export lists them comma-separated); the
  lots table and anything picked from it keep each lot's own part number.
  DDR3 and DDR4 stay on the family rule above.
- **A product's lots table names each lot by PO and line** — `PO-1343 #2`, the
  number the PO page shows for that line, with the PO id still the link
  (v1.232.0).
- **The warehouse pill and the attribute chips scope the grouped view's
  lots, not just its products** (v1.252.1, chips v1.518.3). With a warehouse
  or chips picked, a product lists only when one of its lots matches them
  all, opens to those lots alone, and its row — spec, qty and the in-stock
  split, lot and PO counts, cost range, Warehouses — covers those alone, so
  Server never lists a row labelled Laptop. Chip and warehouse counts are held
  per lot the same way. A lot typed differently stays findable by search.
- **A placeholder part number doesn't group** (v1.518.3). Lots whose part
  number is `mixed`, `N/A`, `unknown` and the like are each their own
  product, as if they had none, so unrelated modules never share a row.
- **The grouped view shows each product's last collected date** (v1.467.0,
  RS-598): the newest hand-off (pickup or shipment) among its lots' POs, or the
  PO's date for one from before the hand-off step, with the days since. Each
  lot shows its own. A partial transfer's clone keeps its PO's date.
- **The desktop Inventory table sorts by any column** (v1.332.0, Last
  collected v1.467.0): Product, Part #, Qty, Lots, Warehouses, Cost, Sell,
  Last collected. A click goes high → low → low →
  high → back to the bid-sheet order. Blanks sort last, and ties keep the
  bid-sheet order. The server ranks every matching product before it caps
  the list at 200, so the top of a sort is the top of the whole stock. A
  hidden sorted column, or Cost for a non-manager, falls back to the
  bid-sheet order. The export keeps the bid-sheet order.
- **The phone Inventory list is one category → brand → capacity order across
  every page it loads** (v1.258.9), the order the exports use.
- **The phone Inventory list shows each line's sell price to every role**
  (v1.144.2), under the status chip, the way the desktop table and the phone
  Orders list already did. Unit cost, profit and margin stay manager-only
  everywhere — the API does not send them to purchasers.
- Search matches part number, serial number, brand, description and item type
  (v1.42.0), and the PO number, whole or partial (v1.143.0).
- **`#30` finds every lot that is product #30 on its PO** (v1.240.0), as an
  exact match, so `#3` does not also bring back #30. `PO-1483 #22`, as the lots
  table prints it, narrows to that one product.
- **A lot's PO link opens the PO at that product** (v1.240.0): the page
  scrolls to the row with the lot's `#` and highlights it for a few seconds.
  A sell-order line's "from PO" link does the same. The `#` is in the link
  (`?line=22`), so a copied link lands there too.
- After a transfer or add-to-order, the list and its facets reload with every
  active filter, including Show sold, Hide pending and the attribute chips
  (v1.179.0).
- The **Refine** panel of attribute chips folds away on a click outside it.
  Since v1.318.0 it folds on the click itself, not the press, so the click
  still lands on the row it was aimed at. A picked chip keeps its label under
  the mouse. Monitors ▸ WeChat uses the same panel.
- Export honours the row selection, one worksheet per category, with designed
  workbook styling (v1.30.0, v1.31.0). Select/unselect all lots in the current
  filter (v1.19.0). Select all takes every sellable lot the filters match,
  including products past the 200 the list shows, and the bulk actions and
  export receive the whole set; export posts the selection, up to 5000 lots
  (v1.230.2). Each lot is held to the warehouse and the attribute chips on its
  own, so a lot typed differently inside a matching product stays out, and a
  lot sold, archived or emptied since the list loaded doesn't join. Such a lot
  also leaves the set Select all counts, so it can still finish and clear
  (v1.238.1). The grouped view reads up to 5000 lines, enough for Show sold
  (v1.237.1).
- **The export and both screens read in the vendor bid sheet's order** — brand,
  then capacity, speed, numerically collated with blanks last (v1.107.0), and
  category rank ahead of it on the screens, which have no tabs to group by
  (v1.111.0). One implementation serves the workbooks and the lists. The
  screens read the whole book in pages of 200 (`GET /api/inventory?limit=&cursor=`,
  v1.258.5); until then they took the newest 200 rows and ended there with no
  sign that they had, the phone's totals included. The bid sheet's RAM tab (and its packing tabs) put a device-group /
  DDR-generation grouping ahead of that order (v1.129.0); the export and the
  screens do not.
- Other-type stock can be filtered by Untyped (v1.49.0).
- Spec fields on an inventory line are editable in place on desktop.
  **The inventory editor saves whatever stage the PO is at** (v1.192.1):
  sell price, status, condition, part #, health, RPM and specs land on a
  Ready to Pay or Done PO too, sold or not. Only qty and unit cost freeze from
  Ready to Pay on. They show dimmed, with a line linking the PO and saying
  to move it back to Reviewing. A save sends only the fields that changed.
- **Committed sell orders reserve the units they name**, not the whole lot.
  Since v1.197.0 one rule computes them everywhere. That covers the sell-order
  picker, a sell order's max qty, the transfer limit, the inventory list's
  `committed_qty` (managers) and both editors. A recount in the inventory
  editor may go down to the committed units, not below. A status change waits
  until nothing is committed; until v1.197.0 any qty edit was refused once a
  single unit was committed.

## Sell orders

- **Money state and stage locking** (v1.540.0).
  - The order summary shows **Received** (RMB Flow receipts and linked bank
    payments, converted into the order's currency), **Balance due** and
    **Margin** (profit over cost, coloured by sign) under the total. A short
    payment reads "Remaining $X" in amber, not as an error; a paid order
    reads Paid in full. Received is shown to those who can read RMB Flow or
    bank payments, margin to those who can read costs.
  - The list has a **Due** column: what is still owed from Shipped on, with
    the invoice due date ("by Dec 15"; "Overdue since Dec 15" in red once it passes). A Done order with
    no receipt or payment linked reads **No receipt** there, and its page
    opens with a red "Done, but no receipt is linked" banner.
  - **From Shipped on, the products, prices, customer and currency are what
    the customer was sent**: they read as on a Done order, behind an
    **Amend…** button that asks why. The reason is stored as an `amended`
    event in History. The API refuses the change without one (409
    `amend_required`), for edits, Adjust total and Move lines alike. Status
    moves, notes and evidence stay open.
  - The status dialog names its note for the step (Shipping note, Invoice
    note, Payment note). **Awaiting payment asks for the invoice amount and
    due date** (Use order total fills the amount); both show with the step's
    evidence. Mark shipped no longer says the customer is notified.
  - Archive is a plain button: archiving only hides the order.
  - Creating an order from inventory shows, per line, how many units other
    orders hold, and caps the quantity at what is free. A lot taken by
    someone else meanwhile is marked on its line with what is free and who
    holds the rest (API: `code: committed_elsewhere` with the conflict).
    Profit and margin there are coloured by sign.
- **The list's Total is in the order's own currency** (v1.420.1): ¥ and the RMB
  amount on an RMB order, the same figure as the order's page, and $ on a USD
  order. The status tiles, the Excel export and the add-to-order picker stay in
  USD.
- **A sell order is a full page** (v1.194.0), `#/sell-orders/:id`, rendered
  in place of the list as a PO's page is. It was a popup before.
  - **An open order is the editor** (v1.375.0): anything short of Done or
    Closed opens with the stepper, line inputs and customer ready to change;
    there is no read-only page or Edit order button any more. The old
    `/:id/edit` address opens the same page. Done and Closed orders stay
    read-only, with Reopen. They keep the editor's brief as text: a Done
    order shows the stepper with nothing clickable, and both show customer
    and currency (v1.444.0).
  - The line items and editing controls are on the left. The order summary,
    evidence and internal notes are on the right; under
    1100px everything stacks into one column.
  - The page head carries the downloads, Pack mode, After-sales, Discard
    (close the order), Reopen, and Archive / Unarchive.
  - A sticky Cancel / Save footer appears once something is changed
    (v1.375.0). Cancel confirms before putting the saved order back
    (v1.377.2); Save stays on the order, reloads it and shows a toast.
    Controls stay disabled through Save and its reload, so a delayed response
    cannot erase fresh edits (v1.377.2). Sign / Withdraw sign-off hide while
    there are unsaved edits, since a sign-off approves the order as saved.
  - A line can grow to what its lot still has free. A line whose lot has
    nothing left to offer reads "No longer available — set it to 0 or remove
    it" (v1.194.1, v1.219.0). That covers a lot that left Reviewing or Done,
    one whose PO was archived, and one that other committed orders hold in
    full. Saving refuses such a line above 0.
  - **Add inventory sits in the products toolbar while editing** (v1.250.0),
    the accent button beside the search box, where it was a small button
    under the last line. Adding clears the search, scrolls to the first line
    added and flashes each new one.
  - **Internal notes can be written at any time** (v1.249.0), Done and
    Closed included: on those the notes box saves on its own, with Save /
    Cancel once it differs from what is saved; leaving the page with it
    unsaved asks first (v1.255.1). An open order folds notes into the
    editor's own Save.
  - **The order keeps its own files in an Attachments card** (v1.294.0),
    between Internal notes and History, in view and edit mode alike. A
    manager drops or picks the marketplace sale record, the invoice sent or
    a packing list there (PDF, images, XLSX, CSV, within the workspace upload
    cap); each lands as a row with its name, size, and who uploaded it when,
    with a remove control. Images open in the lightbox, other files in a new
    tab. Uploads and removals save at once, so a file dropped mid-edit
    survives a cancelled edit, and the History records each one. These are
    the order's files; the per-status evidence stays with its transition.
  - **The order's History is the last card in the right-hand column, folded**
    (v1.248.0; in the side column since v1.248.2); a click on its heading
    opens it.
  - **The Vendor price import card is at the top of the right-hand column**
    on an open order (v1.248.3; first in the left card in v1.248.1, under
    the products before that). It was removed in v1.297.0 (RS-324) and
    restored in v1.402.0 (RS-497); see *Vendor bid sheet* below.
  - **A search box over the products narrows the list** (v1.248.0), in view
    and edit, like Pack mode's: a part #, serial or PO number matches with or
    without its dashes, and words match the item's name and spec chips
    (`sodimm 2666`), every word somewhere in the row. `/` jumps to it and Esc
    clears it. It changes only what is listed — the line count, the order
    total and what Save sends still cover every line.
- **Every line shows its product's # on the order** (v1.219.0; one per
  product since v1.220.3; stored and never renumbered since v1.235.0) — `#3`
  before the item name, in view and edit: the number the packer labels the
  items with and the receiver checks the box by. Lines of one product
  (several PO lots of one part) share its #, and **the order lists its lines
  in # order**, so the page and Pack mode read alike.
  - **A new order numbers its products once, 1..N, in the order the Packing
    list shows them** — warehouse tab, then category, device, DDR
    generation, brand / capacity / speed — through the whole file.
  - **Every product added later takes the next #, in any status** (v1.235.0;
    past Draft only from v1.230.0). A Draft no longer sorts a new product in
    among the others: a # never moves once given. Products added in one save
    are numbered among themselves in packing-list order, and a later save's
    go after them. A new lot of a product already on the order — same
    warehouse tab, same part / label / condition — joins that product's #.
    Both packing lists keep their sorted rows, so a later product prints in
    its sorted place with its later # (`#1, #2, #9, #3`).
  - **One RAM series is one #** (v1.404.0, RS-499; narrowed in v1.414.2,
    RS-518). A series is one module family, read off the part number through
    its speed, with the same label (brand, capacity), rank and short code, in
    any condition (v1.449.0, RS-574: a Used lot no longer stands apart from
    Pulled — Tested ones, and a fold lists each condition its lots carry).
    Lots of one series take one # in a warehouse tab, so
    `M471A1K43CB1-CTD` and `…CB1-CTD7Q` are both `#1`, while `…CB1-CRC` gets
    its own # even though its short code is also CB1. A blank rank or short
    code stays apart from a recorded one, and a part number no scheme reads
    (Kingston, for one) doesn't fold. Stored #s never change, so an order
    numbered between v1.404.0 and v1.414.2 can show two rows under one #.
    Lines numbered before v1.404.0 keep their own #s, and since v1.409.1
    (RS-508) a new lot of a part numbered that way joins that part's #. The
    packing lists still print each part number as its own row under the
    shared #.
  - **The order table folds a series into one row** (v1.404.0). In view and
    edit, and in every grouping, two or more lines of one series show as one
    row, closed by default. The row shows its # (`#1`, or `#2, 9` when its lots
    hold several), the label, the short code, the spec chips, with differing
    values joined, and the family as `M471A1K43CB1-CTD*`, whose part numbers
    are listed on hover. Qty and total are
    summed. When the lots share a unit price, it shows as one value, and in
    the editor that field sets every lot's price at once. Otherwise the row
    shows the price range. The chevron opens the row onto its lots, each with
    its own qty, price and ✕. A fold that holds a lot just added opens by
    itself.
  - **Each product row has a ⋯ menu: move it or remove it** (v1.524.0,
    RS-726). It is on a folded row and on a product with one lot; a lot inside
    an open fold keeps its ✕. Both actions ask for a number of units and choose
    the lots by PO number, showing them in the dialog. *Move to another sell
    order* takes the oldest PO's units first; *Remove from this order* takes
    the newest, so the order keeps its oldest stock. Only lots in that row are
    used, so a row under one warehouse moves that warehouse's units.
    - A move goes to a Draft, Packing, Shipped or Awaiting payment order, or to
      a new Draft for any customer in this order's currency. It applies at once
      to both orders or to neither, so it is off while the page has unsaved
      edits. A removal is an edit and waits for Save.
    - Units keep their prices unless one unit price is entered. An order in
      another currency gets them converted at its own rate. A lot already there
      at the same price grows; at another price it gets its own line.
    - A removal clears the pack ticks of lots that leave. A move clears every
      tick of the lots it moves, on both orders (v1.525.1), and also clears
      both orders' negotiated totals and outdates their sign-offs.
    - The line beside the Move button names the order or customer the units go
      to. Enter in a search or customer box doesn't submit (v1.525.1).
    - An order keeps at least one product, so neither action can empty it. From
      v1.525.2 a move also can't leave only lines at 0.
    - From v1.525.2, units of an eBay sale can't be moved off the order it
      raised; History shows the old and new price when the move changed it;
      and the dialog shows each lot's condition when they differ.
  - **A price edit reaches every line of the product** while they share one
    price. Once they differ, as after a move at another price, it changes only
    the edited line (v1.525.2). A lot on two lines counts its stock once.
  - **A RAM line's title carries its short code** (v1.404.0), next to the
    item name; a line with no code still says *Short code: Not recorded*
    under it.
  - **Removing a packed line asks first** (v1.387.0). A lot's ✕ opens *Remove a
    packed item?*, naming the part, because the save drops the line's Pack
    mode tick for good. A line not yet packed, or one added in this edit,
    goes at once. The editor learns which lines are packed from
    `GET /api/sell-orders/:id/pack`; if that read fails, nothing asks.
  - **Nothing renumbers** (v1.235.0). Removing a lot leaves a gap. A lot
    removed and added back in a later save is a new product with the next
    #; within one save it keeps its #. A spec edit, a transfer, a warehouse
    change or archiving the source PO moves no #. A lot that moves to
    another warehouse prints under that warehouse's tab, so a product can
    show its one # on two tabs. A lot whose spec or part # is corrected — or
    a hand-typed line re-worded — keeps its product's # (its items may
    already carry the label) but prints as a row of its own under that #,
    so the sheet never shows one lot's spec for another's items. Setting a
    line to 0, editing a price, or saving the order as shown never did.
  - The # is stored (`sell_order_lines.product_no`), and so is the order's
    next one (`sell_orders.next_product_no`); the editor sends each saved
    line's row id, so a line keeps its # through the save's rewrite (by its
    lot, or a hand-typed line by its text, when an API caller sends no id).
    Orders that existed before v1.235.0 kept the numbers they showed: the
    backend froze them on its first boot, and an order the previous release
    saves while a deploy rolls shows — and on its next save keeps — the
    numbers that release showed. A line with no # stored yet always shows
    the one it will get. A line added while editing reads *new* until the
    save numbers it. A hand-typed line joins a product only in its own
    warehouse. "N products" on the order, the sell
    orders list and its export count #s.
  - A product's place on the sheet comes from its first line by PO and
    product # — 0s included — and a tie on everything the sheet sorts by goes
    by part # (v1.221.0).
- **A line that can't ship can be set to 0** (v1.219.0), keeping a record
  that it was on the order. (Removing it renumbers nothing either since
  v1.235.0: it leaves a gap.) Any line already on the order may go to 0 in the
  editor, including one whose lot is gone; a line being added still needs at
  least 1, as does a new order (and the MCP create tool). Since v1.220.2 the
  server holds that rule too: a save may hold at 0 only a lot already on the
  order, and a 0 for any other lot — or an id no lot has — is a 400. A line at 0 holds
  nothing: it reserves no stock, sells nothing on Done, records no market
  price, is left off the bid sheet and both packing lists (its product keeps
  its #, which the sheet then skips),
  and keeps its price through a negotiated total. An order whose lines are
  all 0 can't move to Shipped, Awaiting payment or Done, and has nothing to
  pack: both packing-list buttons are off for it (v1.220.2). A hand-typed line is
  no longer capped at its saved qty. Archiving a PO leaves a sell line held
  at 0 alone (v1.220.2): it is not a conflict and is not removed. Removing
  the PO line it names doesn't block either: the sell line becomes a
  hand-typed line and keeps its # (v1.235.0).
- **Products group By warehouse or By PO, or show Combined** (v1.194.0;
  Combined since v1.375.0). The switch on the Products header is remembered
  per user (preference `sellOrders.lineGroup`: `warehouse`, `po` or `none`,
  default by warehouse).
  - Combined is one table in the order's # order, with a Warehouse column and
    the "From PO-…" reference under each line.
  - By PO orders the groups numerically and puts hand-typed lines last under
    "No PO", matching the "Packing list by PO" download. It shows a Warehouse
    column. Inside a group, either way, the lines keep the order's # order
    (v1.220.3; By PO went by the PO page's line # before).
  - By warehouse groups on where each line's lot is now — the warehouse the
    packing lists file it under (v1.221.0; the warehouse the line was saved
    with before, which a transfer left behind) — and shows the "From PO-…"
    reference under each line. By PO's Warehouse column reads the same.
  - PO references are links, while editing too (v1.375.0): leaving with
    unsaved edits asks first.
- **A line carries its number on the source PO** (v1.196.0): the `#` the PO
  page shows for that line.
  - By PO shows it as a grey `PO #3` badge after the item name, in view and
    edit mode (v1.198.2). Hovering reads "Line 3 on PO-1432". Each card lists
    its lines in the order's # order (v1.220.3), so the badges need not run
    in sequence, and a hand-typed line has no badge. It is a badge,
    not a column, on purpose: a leading `#` column (v1.196.0) read as the sell
    order's own row number, and an "ID in PO" column (v1.197.3) was tried and
    dropped.
  - By warehouse's reference reads "From PO-1432 #3".
  - Lines picked in edit mode, from the picker or Inventory → Add to sell order,
    show the number before saving.
  - The number is the product's stored `#` on its PO (v1.234.0; a live rank
    before). Removing a PO product renumbers nothing on either page, and a
    lot split off by a partial transfer shows its source's `#`.
- **Each line shows its spec as tags** (v1.194.0).
  - RAM: Desktop / Server / Laptop, classification, rank and speed (rank and
    speed accented).
  - SSD / HDD: interface, form factor and health.
  - The tags are read live from the line's lot, so a line added while editing
    shows them before the save. A hand-typed line, or one whose lot is gone,
    shows its saved spec text instead.
  - `GET /api/sell-orders/sellable` and the `search_sellable_inventory` MCP
    tool return the same fields plus `sourceOrderId`.
- **Only a Done or Closed sell order can be archived** (v1.193.0). Shipped and
  Awaiting-payment orders still reserve their units, and an archived order
  leaves the inbox, so archiving one would hide stock it holds; the API refuses
  it and the Archive button is offered only on Done and Closed. An archived
  order can't be moved back into either committed status.
- **The add-inventory picker says when it is cut off** (v1.193.0): it shows the
  first 200 sellable matches and asks for a narrower search when there are more
  (`/sell-orders/sellable` returns `hasMore`).
- **Inventory lots can be added to an existing sell order** (v1.175.0). The
  desktop Inventory selection bar and toolbar offer "Add to sell order" beside
  Create sell order.
  - The picker lists the open orders (Draft, Packing, Shipped, Awaiting payment; not
    archived), searchable by order number or customer.
  - Picking one opens that order's edit page with the selection appended
    (a modal until v1.194.0).
  - Lots already on the order are skipped, with a notice when that is all of
    them. A new line takes the price the order already has for that product,
    else 0.
  - Saving clears the Inventory selection; leaving the page without saving
    keeps it (v1.194.0). The page offers no Archive or Discard on this path.
- **Each line links back to its PO** (v1.174.0). The sell order view shows a
  "From PO-…" link under a line that was picked from inventory. A free-typed
  line has no PO.
- **Done needs every active manager's sign-off** (v1.226.0). The order page
  carries a Sign-off card under the summary: each manager signed (with when),
  waiting, or needing to sign again, and the viewer's own Sign off / Sign
  again / Withdraw. Managers sign in Draft, Packing, Shipped or Awaiting payment, each
  for themselves.
  - `POST /api/sell-orders/:id/status` to Done answers 409 naming who is
    missing, and the stepper's Done step is locked with the same names.
    Signing only unlocks Done; a manager still moves the order there.
  - A sign-off approves the order as it stood: the customer, the currency and
    each line's item, qty, native price and lot. Changing any of them — in the
    editor, by a negotiated total, or by a PO archive taking a line off —
    leaves earlier sign-offs reading "needs to sign again". Notes, the
    receiver, warehouse moves and evidence don't, nor does reordering lines
    or re-saving at a new FX rate. The edit page warns before such a save.
    A sign-off names the version the manager read: if the order changed in
    between, `POST /api/sell-orders/:id/signoff` answers 409 and the card
    re-reads the order.
  - Who is required is worked out live: every active manager. Reopening a
    Closed order clears its sign-offs; reopening a Done one keeps them
    (v1.311.0), so an order put back unchanged goes straight to Done again. History logs each sign-off and
    withdrawal, and a sign-off notifies the managers still to sign. Orders
    Done before v1.226.0 carry none.
- A **draft sell order is a proposal**; inventory is claimed only on promotion
  (v1.41.0). Drafts can move straight to Awaiting payment (v1.13.0).
- **Packing sits between Draft and Shipped** (v1.230.0). It marks a Draft whose
  goods are being boxed.
  - **Getting in and out.** Opening Pack mode moves a Draft there; any other
    status stays as it is, and if the move is refused, packing goes on
    quietly. The stepper can also set it. A Packing order can step back to
    Draft, the only backward move besides reopening.
  - **Like a Draft, it reserves nothing.** Leaving it for Shipped, Awaiting
    payment or Done runs the promotion stock check. Entering it therefore
    never fails on a rival's claim, but a rival Draft promoted meanwhile can
    still take units already in the box. Mark shipped then says so.
  - **It counts as open** wherever a Draft does: hide-pending, the Add to sell
    order picker, sign-off, and the PO archive and line-removal checks.
  - **What it doesn't do.** It asks for no evidence, and it can't be archived.
  - **Numbering.** Being past Draft, inventory added to it appends its #
    (above).
- **A Done order can be reopened to Awaiting payment** (v1.311.0, RS-343), to
  correct a sale marked Done by mistake or with a wrong line or price. Any
  manager can do it from *Reopen* on the order page with a note; the note
  lands in History and is appended to the order's notes, as a Closed reopen's
  does. The request has to name the order as Done (`from: 'Done'`), so a save
  from an editor opened before the order went Done can't reopen it
  (v1.312.1). The editor's own saves name the status they were opened on too,
  and a move someone else made since is refused.
  - **The stock comes back.** Every unit the sale consumed returns to its lot,
    and the order holds it again as any Awaiting-payment order does, so no
    other order can take it meanwhile. A lot gets back what the sale actually
    took, never more than it had before the sale (v1.312.1). A sold-out lot
    leaves Sold for the status it was sold from, read off its `sold` event's
    `priorStatus` (v1.312.1; a sale recorded earlier falls back to its PO's
    line status), holding what this order took, since another sale may have
    taken the rest. Each lot's history reads "Sale reopened +N". The PO's
    goods total doesn't move.
  - **So does the rest of Done.** The sale's market data points are
    withdrawn, and a part whose last price came from them falls back to its
    previous one. History lists the withdrawn prices on the reopen (v1.312.1).
    The order leaves the dashboard and contributions until it is Done again.
    It keeps its sale date throughout, so a corrected sale stays in the
    period it was made in (v1.312.1).
  - **Refused, changing nothing,** for an archived order (unarchive it first),
    while an after-sales case on it is open (v1.312.1), and when a lot can't
    take its units back: its PO is archived or no longer at Reviewing or
    Done, or the lot was archived. The refusal names the lot or the case.
  - Done reopens to Awaiting payment only. Draft would drop the reservation,
    and an after-sales case can't be opened on a Draft. A reopened sale goes
    back to Done: it can't be Closed, and its page offers no Discard
    (v1.312.1). Taking its goods back is an after-sales return.
- Creator-only reopen (v1.15.0).
- **Who was paid is read from the payments themselves** (v1.520.0); nobody picks
  it. Only the order's Payment card shows it: the order page's *Payment
  receiver* field and the list's column are gone (v1.527.1).
- **One Payment card shows how the order was paid** (v1.523.0), in the side
  column: the bank payments linked to it and its RMB Flow entries (Sale entries
  and its cases' refunds), each with its own net received, and the order total.
  An order can have both kinds, several of each. Each row links to its payment
  or entry. A manager adds one through a **RMB Flow | Business Account** switch:
  - **RMB Flow**: *Record receipt*, which starts on the manager of the order's
    latest receipt (v1.520.0), else on the manager recording it, as when that
    person is no longer active (v1.310.2); its suggested amount is what the
    order itself still lacks. *Link existing* searches the received entries that
    name no order; linking one makes it a Sale here and clears its sign-off.
    A receipt with no payer reads *No payer named*, and the search also finds
    the manager who took it (v1.525.2).
  - **Business Account**: a search over unlinked, settled payments received,
    and a confirm. Not offered on a Closed or archived order. Refunds are linked
    on the Payments page, and links are removed there.
  - Others see the sides their tabs open, with nothing to link. Linking never
    changes the order's status. See [RMB Flow](#rmb-flow).
  - **In the order's currency** (v1.542.0, RS-756). A dollar order's RMB
    Flow rows and net received read in dollars, the book's yuan beside them in
    small type, and *Record receipt* weighs a part payment or an overpayment in
    dollars too ("$3,000.00 (¥21,300.00) of the order's …"). When the form asks
    for a second click, the line beside *Save anyway* says why: a part payment,
    or a book more than 2% over the order. Recording or linking a payment moves
    the order summary's *Received* and *Balance due* at once, without a reload,
    and leaves a draft being edited as it was.
- **A Fees card holds what the sale cost us** (v1.530.0): shipping, payment
  processing, marketplace, packing, customs and duty, insurance, testing and
  repair, or another named fee, each with its dollar amount and note. A fee is
  a payment, so there are two ways to add one:
  - **Record fee** opens the RMB Flow's own form with **Fee** and this order
    set, and writes an `AC-n` entry. A yuan amount reads here in dollars at the
    rate on its date. Money received back lowers the total.
  - **Link payment** files one already made. A Business Account payment can be
    shared between orders: this order takes an amount, and the dialog shows what
    other fees hold and what is left, which it can't exceed. An unlinked RMB
    Flow entry of kind Other becomes the fee whole.
  - *Edit* opens the form the fee came from. A share is unlinked there; an RMB
    fee is voided on its entry. A payment that fails or is reversed stays listed
    but isn't counted.
  - The order summary adds *Fees* and *Net after fees*, the list shows fees
    under the total, and the export has a Fees column. Nothing else reads them:
    the customer's total, payments received, sign-offs, the dashboard, PO profit
    and commission are unchanged.
  - Fees can be added at any stage, Closed included, but not on an archived
    order. Anyone who sees the order sees them; which payment it was needs that
    book's tab, and only managers change them. A fee with no payment of its own
    (not yet paid, or kept back by PayPal) can't be entered.
- **The desktop list flags an order with internal notes** (v1.239.0): a note
  icon beside the customer on each row whose note isn't blank.  Hovering or
  tabbing to it shows the note in a card (line breaks kept, clamped at 14
  lines); clicking or tapping it pins the card until the next click, and never
  opens the order (v1.239.1).  To copy from a note, open the order — the card
  takes no pointer, so it never blocks the icon on the row below, and a press
  on it only dismisses it (v1.239.1).
- **Negotiated final-price adjustment** with an order-summary breakdown card
  (v1.22.0, v1.23.0).
- **Vendor bid sheet**: export a bid-sheet XLSX for the vendor (v1.21.0).
  The sheet ships pre-sorted the way the desk reads it, with an autofilter
  across the header row and no sheet protection (v1.51.2). **It prices a
  part once, not per condition**: there is no Condition column, and a part
  held in two conditions is one row with its qty summed (v1.242.0). **RAM
  bids group by short code and spec** (v1.347.0): Brand + Short code + Speed +
  Rank, with Capacity, Generation, Type and Class also kept separate. Matching
  lots across POs, warehouses and part numbers share one row with their qty
  summed. Equivalent speed spellings compare in MT/s. The Part Number cell
  lists every live member, comma-separated; a zero-quantity lot stays out.
  Without a recognized code or a complete spec, the earlier grouping applies:
  DDR5 by Brand + Type + Capacity + Rank + Speed + Class (v1.255.0), other RAM
  by part number and label. Known and unknown chip codes never share a bid
  group. Packing lists and product `#` keep their existing grouping.
  - **The filled sheet fills the order's sell prices** (v1.21.0; removed in
    v1.297.0 by RS-324, restored in v1.402.0 by RS-497). The vendor fills
    the Unit Price column and the manager drops it on the order's *Vendor
    price import* card (`POST /api/sell-orders/:id/price-import/preview`,
    manager only, 8 MB, refused on Done/Closed). The preview matches rows by
    canonical part number, a grouped cell's parts each at the row's price,
    and flags rows not in the order, unpriced, invalid, duplicated or
    priced per condition on a pre-v1.242.0 sheet. Confirming
    fills every line of each matched part. Nothing is written until Save,
    and since v1.414.0 (RS-516) Save only prices the order. The card is shut
    while the order's currency is switched but not saved, since the template
    and the preview price in the saved one (v1.409.1). It reads
    the sheet through the reader the Market import and Review mode share.
  - **Sync to Market** (v1.414.0, RS-516, managers) updates the Market sell
    price from an open order, as its own action on the same card (`POST
    /api/sell-orders/:id/market-sync`). It asks for a percent above 0 and up
    to 100, starting at the manager's last-used one (90 the first time), and
    lists each priced part on the order with its order price, in the order's
    currency, and resulting Market price, in USD as the Market page shows it
    (v1.414.1). Confirming records the ticked parts at once, at the percent of
    their saved qty-weighted USD price, as plain `bid:<order>` readings: no
    note and no mention of the percent on the Market side. A lot priced at 0
    is left out of that average. If the order's lines changed after the dialog
    opened, the sync is refused and writes nothing. The order's prices don't
    change. The button waits while the order has unsaved changes. A later sync
    of a part replaces the order's earlier reading, and closing the order
    withdraws its readings (the history's *closed* entry lists them). Done keeps
    a synced part's price and records the full `sale:<order>` price only for
    parts never synced (v1.428.0, RS-552). Moving an order to Done checks this
    first: the Done dialog names the priced parts not yet synced and offers the
    sync, limited to those parts, and the manager can still continue. A part
    synced and then repriced still counts as synced, so it needs syncing again
    before Done. A part the order stops pricing
    (removed, or held at qty or price 0) has its reading withdrawn on the next
    save, sync or Done (v1.414.1, RS-517).
  - **The same sheet prices the PO in Review mode** (v1.313.0). Since
    v1.347.0 that preview expands grouped part-number cells and matches any
    Short code column as well, so Micron VPP and WSM under one module number
    can take different quoted prices. Sheets without that column still match
    by part number, and since v1.391.1 (RS-476) so does a Micron line whose
    chip marking is not entered yet (several dies at several prices read as
    a conflict).
  - A lot added to an existing order's edit view starts at its sell price,
    in the order's currency (v1.297.0; a CNY order's prefilled lots still
    start at 0, since the rate loads after them); before that it started at
    0 unless the product was already on the order.
- The price template splits into one worksheet per category with per-attribute
  spec columns and image URLs (v1.25.0, v1.27.0). **The RAM tab groups its rows
  with merged label columns left of `#`** — "Desktop & laptop" / "Server", then
  DDR3 / DDR4 / DDR5 — ahead of the brand/capacity/speed order; the filter
  dropdowns start at `#` because Excel won't sort across unequal merges
  (v1.129.0). Each label column carries its own light palette and each row a
  paler wash of its generation, so a group reads as a band; the yellow
  `Unit Price` column is untouched by it (v1.130.0).
- **The packing checklist is a separate download** — `Packing list` in the
  Download menu (a button beside the bid sheet until v1.293.0),
  `GET /api/sell-orders/:id/packing-list`, managers only. It
  carries per-warehouse `Pack - <warehouse>` tabs (v1.28.0) with tick boxes,
  quantities and subtotals but no prices, and it lived inside the bid-sheet
  workbook until v1.130.0, which meant the vendor's copy carried it. Its RAM
  sections repeat the bid tab's merged labels and colours on two reserved
  leading columns — reserved on every pack tab, so two warehouses on one order
  read alike. Both files come from one query and one sort, so a picker and a
  bidder find a product in the same place. **Every row names
  its source in a `From PO` column after Part #** (v1.216.0): `PO-1442 #3`,
  the line's # on that PO's page; a row of hand-typed lines alone reads `—`.
  **A product is one row with one tick box** (v1.220.3): a product from
  several PO lines stacks them in its `From PO` cell, a line each with its
  share — `PO-1445 #2 × 13` above `PO-1460 #3 × 12` (`No PO × n` for a
  hand-typed share) — POs in numeric order, hand-typed last, and the row grows
  to show them. v1.220.0 had split such a product into a bold product row and
  a tickable row per PO line; that went back to one row once the # became one
  per product. A product from more PO lines than one row can show (Excel
  caps a row at 409pt) goes on over further rows, its #, tick box and other
  cells merged down them (v1.221.0). Its per-lot details — health, rank, the
  part # spelling, the bid sheet's Image URL — come from its first line above
  0, so a lot held at 0 never speaks for what ships; its place, device and
  generation stay with the line that numbers it (v1.221.0).
- **The packing lists carry no photos** (v1.220.1). v1.220.0 embedded a
  thumbnail of each lot's label scan in a `Photo` column after the tick box,
  fetched at export time; it was taken out the same day as not needed on the
  sheet, so Part # sits right after the tick box again and the export fetches
  nothing. The photo is on screen in Pack mode instead, and the bid sheet keeps
  its Image URL links. The download buttons stay disabled while a file is
  being prepared.
- **Both packing lists number their rows by the product's # on the order**
  (v1.219.0; per product since v1.220.3): a `#` column first, before the tick
  box, so the label on an item matches its row. A new order's count runs
  1..N down the file and never restarts on a new tab. A product added later
  keeps its row in its sorted place and carries its later # (v1.230.0; in
  any status since v1.235.0), and a removed one leaves a gap. The by-PO file and a one-warehouse
  download show each product the same # as the full list, and a product held
  at 0 leaves a gap. The bid sheet's own `#` column is a plain row index per
  tab, not this number.
- **The packing list also comes cut by PO** (v1.189.0) — `Packing list by PO`,
  the same route with `?groupBy=po`: one tab per PO per warehouse
  (`PO-1442 - DEN`), POs in numeric order, hand-typed lines on a
  `No PO - <warehouse>` tab. Each tab is a warehouse tab in miniature —
  category sections, the RAM device / DDR-generation labels and tints, tick
  boxes, subtotals and a PO total. Each tab adds a **PO #** column after
  Part # (v1.197.3; "ID in PO" until v1.236.0): the product's # on that PO. A row that folds several
  lots of the PO stacks their IDs in that cell the same way (`#2 × 13` above
  `#3 × 12`, v1.220.3); the tab already names the PO, so it has no `From PO`
  column. A tab is cut from the numbered products, so its rows run in the
  plain list's order under the same device and generation labels, with
  its own lots' details (v1.221.0). A warehouse picker at the foot of the
  Download menu (beside the buttons until v1.293.0; shown when the order's
  lines above 0 span more than one — a warehouse
  holding only 0 lines isn't offered, v1.220.2) narrows either packing list to
  one warehouse (`?warehouse=<short>`); the bid sheet always covers the whole
  order. Both packing lists place a line by where its lot is *now* — the lot's
  own warehouse, else its PO's — not the warehouse the line was saved with,
  so a lot transferred after it went on the order is picked where it sits
  (v1.189.1).
- **The three exports share one `Download` button** (v1.293.0): a dropdown
  in the page head with a row each for the bid sheet, the packing list and the
  packing list by PO, each row carrying its explanation as a subline, and the
  warehouse picker at the foot when there is one to make. The rows for the
  packing lists are greyed when every line is at 0; the button is disabled
  while a file is being prepared; Escape and an outside click close it.
- **A line can ask for more than its lot holds** (v1.517.0, RS-715). In the
  order editor a manager who types a lot line's qty past the lot's free units
  gets *Add found units?*. It names the lot and what it has free, and takes
  the extra count and a required note. Confirming adds the units to stock at
  $0 (*Found stock* under *Inventory*). The order gains a line for the found
  lot, at the same price and under the same product, which Save puts on the
  order. History records *Found +N on PO-x #n* with the note, and the line
  carries a *Found* chip whose tooltip is the note. Cancel leaves the qty at
  what the lot has.
- **Pack mode: a manager ticks the order into the box** (v1.218.0, desktop
  shell, built for an iPad). **Pack mode** in the sell order's page head opens
  `#/sell-orders/<id>/pack`, a full-window page with no sidebar, top bar or
  tweaks button. It is the on-screen form of the Packing list, and the
  outbound twin of the PO's Review mode, laid out like it since v1.227.0: a
  page head, a progress card, a table with the scan box over it, and a side
  panel with the selected item and a **Finish** card.
  - **Opening it moves a Draft to Packing** (v1.230.0), once per visit.
  - **The progress card maps the order** (v1.317.5). It has one cell per
    product, in # order, labelled with its #:
    - green once packed, amber while short, red at 0;
    - a dashed slot while waiting.

    A long order's cells drop their labels. The count beside it says what it
    counts: *products packed*, or *products packed, DAL only* under *Packing
    from*. The units sit at the end of the legend.
  - **The selected row is framed in ink** (v1.317.5): the row Space and a
    scan act on. Green only ever means packed. A product with no photo gives
    the Selected card one line, not an empty frame.
  - **Products run in the order's own list order**, # order (v1.220.3; by #
    since v1.219.0, grouped by source PO in v1.218.0). That is the Packing
    list's order, except for products added once the order was past Draft,
    which come last here. The packed ones sink to the bottom (v1.228.0,
    below). Each row leads with its product's `#`, the label the packer
    writes on the item, and names the lot it comes from (`From PO-1111 #1`,
    or *Typed in*). When
    the order's lots sit in more than one warehouse, a *Packing from* switch
    narrows the list without renumbering it. Space, the arrows and a scan act
    only on the picked warehouse's lots; a scan that finds a waiting lot only
    in another warehouse clears the switch and asks for a tap (v1.239.2).
  - **A product from several lots is one fold row** (v1.227.0). It shows the
    product's #, part, specs, how many lots and their PO tags
    (`PO-1111 #4, PO-1203 #1 +1`), and the summed count. It starts closed.
    The chevron (or ← / →) opens it to one row per lot, each with its own
    photo, count and tick — and its own part # and condition when they differ
    from the product's, as a lot corrected after it was numbered does
    (v1.235.0; the packing list prints such a lot as a row of its own). Ticking the product row packs every lot still at
    its full count. A lot that was lowered keeps waiting for its own tick, and
    the fold opens to show it. Once every lot is packed, the same tick unpacks
    them all. A product with some lots packed shows a dash in its tick. A lot
    held at 0 is left out of its product. A product whose lots are all at 0
    keeps one greyed row: *Qty 0 · nothing to pack*, with no counter or tick.
  - **Each row shows its lot's photo** (v1.220.0), loaded lazily; a tap zooms
    it, and Esc closes the zoom before it leaves Pack mode. A product row
    shows the first lot that has one. A line with no real scan (typed, or a
    stub scan) keeps an empty slot. The photo comes from
    `GET /api/sell-orders/:id` as each line's `imageUrl`.
  - A lot's count starts at its qty. − / + record a short pick (amber, *Short*)
    or none at all (red, *Not packed*), and lowering a packed lot unticks it.
    The tick confirms the count as shown. Undo reverses the last tick, a whole
    product's included, from a toast.
  - **Unpacking asks first** (v1.387.0). Taking the tick off a packed lot,
    or off a packed product (every lot), opens *Unpack this item?*; Unpack
    does what the tick did before, Undo toast included, and Cancel leaves it
    packed. Packing and scanning ask nothing.
  - **A packed product sinks under *Packed*** (v1.228.0), newest first, as
    Review mode's checked lines do. The products still to pack stay on top in
    # order, and *Hide* / *Show* folds the group away (hidden rows leave the
    ↑ / ↓ order). A partly packed fold stays up until its last lot is ticked.
    A product packed at 0 keeps its place: nothing of it went in the box.
    Ticking the selected product moves the selection to the next one still to
    pack, and a row that changes group slides there. From v1.219.0 to
    v1.227.0 a ticked row stayed in its place.
  - **On a Draft or Packing order the tick writes the count onto the order**
    (v1.228.0; Packing since v1.230.0). Ticking
    a lot below its qty sets that sell-order line's qty to the count:
    - it is an in-place edit, so the line keeps its id and its #;
    - History records it as the editor's own qty edit would be;
    - it clears a price adjustment, as an editor save does;
    - an editor opened before it can't save over it: a save whose lines
      changed since the editor loaded them is refused with "reload"
      (v1.239.2).

    A short pick then reads as packed in full and no longer blocks Mark
    shipped. One packed at 0 becomes the product's *Qty 0* row at the same #,
    and no product is renumbered. Unticking, Undo, or lowering such a line
    puts its qty back and keeps the count. That is refused if its lot was
    archived or sold meanwhile. A line at 0 can only be put back from the
    Undo toast; after that, Edit order does it. Shipped, Awaiting payment and
    Done orders keep their qty: the tick there is progress only.
  - **An order that changes under the page is caught** (v1.525.1). A tick on a
    line whose qty changed since the page read it is refused and the list
    reloads. Mark shipped reads the order again and stops unless every line
    above 0 is packed in full.
  - **Apply sends every flagged count at once** (v1.229.0). A lot lowered
    with − and not yet ticked is only flagged (*Short*, *Not packed*). While
    any is, the Finish card on a Draft or Packing order lists each one by #, part and lot
    (`#12 PO-1111 #4 · Counted 0 of 2`), even while products are still left
    to pack, with **Apply n to the order**:
    - Apply ticks them all at their counts in one request, in one
      transaction. Each line goes to its count as its own tick would set it,
      a 0 included, keeping its id and its #.
    - A lot applied at 0 stays on the order at qty 0. Products packed in
      full sink under *Packed*.
    - One Undo puts every line's qty back, and the selection moves on as a
      tick's does.
    - A lot that is no longer lowered on the server (another iPad ticked it,
      the order was edited) is skipped.
  - **The side panel** shows the selected row: its photo large, part, From
    PO, warehouse, qty and count, and the serials on file. For a product it
    lists each lot's count. Tap a row to select it, or use ↑ / ↓; Space packs
    the selected row. The **Finish** card says what is left to pack. On a
    Draft or Packing order it lists the lots flagged short with **Apply**
    (v1.229.0), and the
    lots ticked short before v1.228.0 with **Edit order**. It also holds
    **Mark shipped**. The panel stays beside the list as it scrolls and is
    never taller than the window: on a short screen it scrolls by itself, so
    Apply and Mark shipped are in reach mid-list (v1.230.1). Below 1024px wide
    (an iPad in portrait) the panel drops under the list and the selected-item
    card is hidden.
  - The scan box takes a Bluetooth or USB label scanner, with nothing focused,
    and matches a part number, a prefix, a recorded serial, then any part
    number holding the text, as Review mode does. Typing filters the list
    the same way too (v1.222.0), with ×, Escape and a fragment that fits
    several parts behaving as in Review mode. The filter searches the whole
    order, packable lines only, even with a *Packing from* warehouse picked,
    so it never hides the line Enter would pack. A product holding a match
    is listed whole, opened while the filter is up. Progress stays on the
    warehouse view. When the part is still waiting on more than one lot, the
    scan ticks nothing: it opens those products, highlights the lots, names
    them by # and asks for a tap on the one that was packed.
  - **The filter also takes a PO number** (v1.241.0): `PO-1343`, `po1343` or
    `1343` lists the lots that came from that PO. Enter on one keeps the
    filter up and packs nothing, since a PO names lots, not one unit.
  - Progress is saved on the server (`sell_order_packs`), so a reload, a second
    iPad or coming back from another app picks up where the count stands; the
    page re-reads when it returns to the foreground. Last write per line wins.
    Progress is kept by the line's lot (or a hand-typed line's text), not its
    row, so saving the order keeps it. A line whose qty changes comes back
    unpacked, unless it was packed short and edited down to exactly the count
    packed. If the order itself can't be loaded, the list says so with *Try
    again* instead of loading forever (v1.220.2).
  - Every control is at least 44px; nothing needs hover. Below 900px the
    condition moves under the item.
  - On a Draft or Packing order with every lot packed at full count, **Mark shipped** opens the
    Shipped dialog (note, packing photos) and moves the order to Shipped.
    Unpacked lots block it, flagged ones included until Apply or their own
    tick sends their counts. Since v1.228.0 a short tick on a Draft has already
    set the line to its count. A short pack from before that release still
    blocks, and the Finish card offers Edit order to match the order to the
    box first. A refused move (a lot taken meanwhile) says
    why and stays on the page.
  - **Each packed product prints its label** (v1.329.0, RS-382; Bluetooth
    since v1.324.0, RS-374). In Auto, the tick that packs a product prints
    that product's label: a row, a whole product, a scan or Apply. Several
    packed at once print in # order, and labels asked for while one prints
    wait their turn. From v1.323.0 (RS-371) the tick that finished the box
    printed one label for the whole box instead; the box label is Review
    mode's now.
    - The label carries the SO number and the date, the product's # large,
      its part number, and the units of it packed. It is the # the packer
      used to write on each item, so the receiver matches an item to its
      line by it.
    - It prints once per product per visit. Ticking a product back and on
      again doesn't print another, a product packed at 0 prints none, and a
      second device packing the order prints nothing on this one.
    - In Manual, ticks print nothing, and **Print label** prints the
      selected product's label. Its tooltip names the product.
    - **The page head shows the label printer** (v1.324.0). It reads *Label
      printer off* with **Connect**, *Connecting…*, or *Label printer on ·
      <name> · Ready*. Where the printer reports a problem, the chip says
      *Out of paper*, *Cover open*, *Busy* or *Needs attention*. In a browser
      without Web Bluetooth it reads *No Bluetooth in this browser*.
    - Connect is Chrome's Web Bluetooth chooser. It works on the Mac, not in
      iPad Safari. The page asks for the five services label printers put
      their serial port on. It speaks the language the service implies:
      Zebra's is ZPL, FF00 is ESC/POS raster, the rest TSPL. The label
      settings can set the language by hand (`pack.labelLanguage`).
    - **Each service's port is named** (v1.327.1, RS-381): the characteristic
      a job is written to, and the one the printer answers on. Until then
      the page took the first characteristic that takes a write. On the
      office's CLABEL CT221D (Microchip's ISSC service) that one goes
      nowhere, so nothing printed. An unknown service's port is guessed,
      preferring a characteristic that acknowledges writes. Jobs go as
      acknowledged writes wherever the port takes them.
    - The status is asked on connect, every 15 s, and before each print, by
      TSPL's `ESC ! ?` or ESC/POS's paper sensor. A Zebra shows only
      connected, and so does the CT221D, which answers neither query. A
      printer out of paper, open or faulted gets no label, and a toast says
      why.
    - The printer stays connected across Pack and Review mode visits in the
      tab. **It reconnects by itself** (v1.330.0, RS-384). When the printer
      sleeps, is switched off or goes out of range, the chip reads *Waiting
      for <name>* and the page tries again, backing off to every 10 s, with
      no chooser. Meanwhile labels go through the print dialog. Connect
      still picks another printer, and Disconnect ends the wait and forgets
      the printer. A printer that comes back without a port the page knows
      is forgotten rather than waited for (v1.332.2).
    - **Tabs share the printer** (v1.483.0, RS-617). One tab owns the
      connection and the others follow it: they show its status, and their
      labels and status checks go through it, queued with its own, so jobs
      from two tabs never interleave. When the owning tab closes, a tab that
      was following connects the remembered printer by itself. Disconnect in
      any tab forgets it in all of them, and Connect in a tab takes it over
      from a tab still waiting for it. Until then a second tab sat on
      *Waiting for <name>*, because a connected printer stops advertising.
      A label asked for in one tab while another tab's label prints waits
      its turn on the owner instead of being skipped or sent to the dialog,
      and a following tab drops an owner that is gone (v1.489.2, RS-627):
      it waits on the lock with or without `getDevices()`, so a closed or
      crashed owner shows as off at once, and while a request is out it
      asks the owner how it is every 10 s, giving up on one that holds the
      lock but has not answered by the next look (10–20 s). Its waiting
      labels then fail with the *print failed* toast and Connect takes the
      printer over. The owner refuses a request that reaches it more than
      10 s late, so a label reported as failed is not printed afterwards.
      A label the owner had already taken before it went quiet fails as
      *may have printed* instead, with a note to check the printer before
      printing it again (v1.511.6, RS-704).
    - A label asked for while the printer is *Connecting…* waits for the
      connect. It goes over Bluetooth once the printer is on, or through the
      dialog if the connect fails (v1.332.2, RS-389); until then it was
      dropped without a word. Labels and the bar's 15 s status checks reach
      the printer one at a time, so a check can't break a label mid-write.
      The dialog counts as done when the browser leaves print media, as well
      as on `afterprint`. A label that fails to draw shows a toast. Either way
      the labels queued behind it go on.
    - After a reload, the page can reach the printer without the chooser
      only through `getDevices()`. Chrome (155) keeps that behind
      `chrome://flags/#enable-web-bluetooth-new-permissions-backend`. With
      the flag on, the remembered printer is waited for on load the same
      way, and the page hears it advertise first. With the flag off, the
      label settings menu says so.
    - **Print label** sits beside the chip. With a printer on, it and the
      automatic print send the label over Bluetooth, with no dialog, and a
      toast confirms each one.
      Without one, they open the print dialog. The settings menu holds *Print
      when packed* (on by default), the stock (50 × 25 mm, the default since
      v1.327.1 and the CT221D's; 4 × 6, 4 × 3 or 2.25 × 1.25 in), the
      language, *Print with the dialog* and *Disconnect*. TSPL gets each
      stock's size and gap in its own unit (`SIZE 50 mm,25 mm`).
      Its choices are saved preferences (`pack.labelAuto`, `pack.labelSize`,
      `pack.labelLanguage`). The settings button shows *Auto* or *Manual*
      (v1.329.0).
    - The label is one drawn picture (v1.324.0). The printer gets it as 1-bit
      dots at 203 dpi, and the dialog prints it as an image at 300 dpi, at
      the stock's size, one label to a page. It is black on white for thermal
      stock. Stock under 1.6 in tall drops the date and the caption and sets
      the rest larger (v1.327.1, v1.329.0).
  - The endpoints (`GET /api/sell-orders/:id/pack`,
    `PUT /api/sell-orders/:id/pack/:lineId`, and
    `POST /api/sell-orders/:id/pack/apply` on a Draft or Packing order only) 403 anyone whose
    real role is not manager. An archived or Closed order opens read-only and its writes 409; a
    Done order can still be packed, since an order can be paid before it ships.

- **After-sales** (v1.251.0). A Shipped, Awaiting payment or Done order's
  page has an **After-sales** button that opens the new-case form with the
  order preselected, and a card in the side column listing the order's
  cases with their status, issue and amount. See [After-sales](#after-sales).
  The list has the same button in each eligible row's Actions column
  (v1.256.0), so a case can be opened without visiting the order first.

## eBay

Desktop only (v1.476.0). Managers send stock to eBay; the eBay role (or a
manager, or a purchaser given the desk, v1.509.0) posts it, records what sold, and ends what didn't. The page is built
around checking inventory, not shipping: no buyer, shipping or fee details are
shown.

- **Publish waits for eBay** (v1.540.0): while eBay isn't set up
  or connected, a listing's Publish to eBay is disabled and says why, with a
  link to Settings ▸ eBay (or, for someone who can't open Settings, who to
  ask). Pasting the eBay link still works. `GET /api/ebay/desk` answers
  whether Publish can reach eBay and the fee rate recent confirmed sales
  paid.
- **Send to eBay estimates the net** (v1.540.0): under the rows
  it shows the sales if every unit sells, eBay's fees at the rate of the last
  180 days' confirmed sales (or that none are known yet), the units' cost
  (for those who can read costs) and the estimated net and margin.

- **Sending stock** (managers). Tick lots in Inventory and press **Send to
  eBay** in the selection bar to send them together, one listing per lot
  (v1.480.0). **Send to eBay** is also in each sellable lot's
  eBay column on the Inventory list (v1.478.0) and on the lot page. It takes one row
  per eBay listing — spec, units, price each — so a lot of mixed specs goes out
  as one listing per spec. The rows must fit the lot's sellable qty. Each
  listing is `EB-n` and starts **To post**. A To post listing can be **split**
  further from the desk.
- **Units on an active listing are held** for eBay through `committedQtySql`, so
  the sellable picker, transfers, sell orders, PO stage moves, lot removal and
  PO archive all treat them as taken. Ending a listing returns its unsold
  units; a sale's units move onto its sell order.
- **The desk** (`#/ebay`). Queue tabs — To post, Sales to confirm, Live, Sold,
  Ended — open on the first with work. Live rows show a time-on-eBay bar that
  turns amber after 30 days. The side panel shows the lot's other listings, a
  **stock check** (on hand / held for eBay / still sellable, with a warning
  when they don't add up), and the history. Sales to confirm can show the
  dismissed sales instead, and **Restore to confirm** brings one back
  (v1.490.0). From v1.501.2 a dismissed card says why it was set aside, and
  restore is refused for an order eBay cancelled or one recorded again on the
  listing since. From v1.511.8 (RS-695) that covers any sale eBay cancelled,
  whatever its status when the sync saw it, a confirmed sale whose sell order
  was closed included; and linking a live listing to another item # is refused
  while eBay still sells its current item, so end that item on eBay first.
  A possible duplicate can also be dismissed with **Not this
  listing**. A sale that arrives after its listing ended or sold out, or for
  more than the listing has left, confirms from the lot's free stock; when the
  lot can't supply it the refusal names who holds the units (v1.490.0). A
  reported sale that looks like one recorded by hand asks first: **Same sale**
  links the two, **Another sale** confirms it (v1.490.0). From v1.501.0 that
  includes a hand record whose order # was mistyped, and **Same sale** gives
  it eBay's number.
- **Linking** a listing posted by hand: paste the eBay listing link (or the
  item number) and it moves to **Live**. The link is stored as
  `https://www.ebay.com/itm/<id>`; one eBay item can't be linked twice. After a
  Publish that failed part-way, eBay is asked about the offer it left (v1.501.0):
  if it went live as another item, linking is refused and Publish records it;
  if it never went live, the ERP forgets it, so price edits and End don't act on
  it. Linking a Live listing to another item does the same with its offer
  (v1.501.2).
- **Sold or not sold.** **Mark sold** takes qty, price each and the eBay order
  #, which is required and can't be one already recorded or waiting on that
  listing (v1.490.0). Each confirmed sale creates a sell order to customer **eBay** at Awaiting
  payment, which a manager finishes as usual; the listing is **Sold** when
  nothing is left. **End, not sold** takes a reason and returns the units.
  Closing an eBay sale's sell order undoes the sale and puts a sold-out
  listing back to Live, still holding the unit, if it then has a unit left to
  offer (from v1.501.2 a late sale on a sold-out listing comes from the lot
  without growing the listing, so undoing it leaves the listing Sold); a published one is then
  checked against eBay by the next sync and ended if eBay no longer sells it
  (v1.490.0). Only units still on the order go back on the listing; any taken
  off it by an edit are already in the lot's stock (v1.525.3), and stay out
  when a second order on the same listing closes later (v1.529.1). A closed
  eBay-sale order can't be reopened: restore the sale on
  the desk and confirm it again, which raises a new sell order (v1.491.4).
- **Inventory list.** Every lot shows its eBay listings as chips (a Live chip
  opens the item on eBay), with an All / On eBay / Not on eBay filter. A PO
  line held by a listing reads "On eBay · EB-n".
- **Market eBay sold price key** (v1.525.0, managers). A second card on
  Settings ▸ eBay takes the CompSniper API key the Market page's eBay sold
  price needs. Save tests it first, seals it, and shows only its last four;
  the card also shows the month's searches used and the parts priced, without a
  sale, skipped and not yet checked. The prod → dev copy blanks the key.
- **eBay connection** (v1.477.0, managers). Settings ▸ eBay connects the
  seller account through eBay's consent page; the refresh token is sealed
  (`EBAY_KEY`) and never returned. Listings use the account's default
  shipping, payment and return policies and its first enabled location, so
  the ERP has no policy settings. The card shows the account, when it must be
  reconnected, and the last sync or eBay's error word for word. It shows
  **Reconnect needed** when the stored sign-in can't be opened because
  `EBAY_KEY` changed (v1.490.0). A reconnect keeps the order history only
  when eBay names the same account both times; otherwise the sync reads the
  last 30 days again. Disconnect says how many published listings it leaves
  behind (v1.491.4).
- **Publish** (manager or eBay role) posts a To post listing to eBay and makes
  it Live; a retry after a partial failure reuses the offer eBay already has.
  The offer's id is saved before the offer is published, so a publish that
  reached eBay without being recorded shows "may be live": Publish again
  records it without touching eBay's quantity, Cancel takes it down on eBay
  first, Split is refused while it is live, and an order for it makes the
  sync mark it Live (v1.490.0).
  A price change on a published listing, and ending it, go to eBay first, and
  eBay's refusal stops the ERP change. When eBay can't be asked (disconnected,
  or the connected account has no such offer), a manager can end the listing
  in the ERP only, with a note saying how it came down on eBay; the history
  records that it was not withdrawn there (v1.491.4).
- **Sync** every 10 minutes (and **Sync now** for managers) reads eBay orders
  and adds each matching line as a sale under **Sales to confirm**. It never
  creates a sell order: a person confirms each one. A cancelled order drops
  its unconfirmed sale; a confirmed one is only flagged for a manager. An
  order line that can't be recorded is skipped, shown on the card and retried
  for a week, and managers are notified after an hour of failed runs
  (v1.490.0).
- The prod → dev copy empties the connection, so dev can't act on the live
  eBay account.

## After-sales

Managers only. A case is the record of a customer coming back about goods
on a sold order: what they report, which products and how many, and how it
ends — the goods come back (**Return**) or the customer keeps them at a
lower price (**Discount**). Purchasers never see the page or the API. In the
sidebar the page is **Sell orders ▸ After-sales**, beside **Orders**, the
sell-order list (v1.531.0; a top-level entry before).

- **Resolving asks for the settlement** (v1.540.0): moving a case
  to Resolved opens a dialog with the resolution and amount, and Move stays
  off until both are set. A new case's amount follows the picked products'
  quantity × sale price (in dollars) until someone types one; the hint under
  it says what it came from.

- **Opening a case** (v1.251.0). `#/after-sales/new`, or the After-sales
  button on a sell order's page or its row in the list (v1.256.0). The form loads the order, refuses one that is
  Draft, Packing or Closed (nothing has shipped, or nothing was sold), and
  lists its products with a checkbox and a quantity capped at the line's
  qty (typed freely, clamped when the field loses focus — v1.255.1). The
  issue is required; resolution, amount and assignee are optional
  at this point. The issue sits in the Resolution card beside them
  (v1.395.0). The amount is in USD or RMB, chosen beside the field and
  starting at the sell order's currency (v1.395.0). A request that names no currency is
  taken as USD (v1.396.1). Cases are numbered `AS-1001`, `AS-1002`… from their own
  counter. The products are snapshotted (label, part #, qty, unit price):
  a sell-order save rewrites its line rows, so the case keeps its own copy
  and the link to the live line only while that row exists.
- **The workflow.** Open → In progress → Awaiting return → Resolved.
  Cancel is allowed from any open stage; Reopen (to Open) from Resolved or
  Cancelled; Awaiting return can step back to In progress. Awaiting return
  needs the resolution set to Return (a discount has no goods to wait for),
  and keeps it: while the case awaits its goods an edit cannot change or
  clear the resolution (409; the select is disabled on the page), so step
  back to In progress first (v1.255.1). Resolved needs the resolution and
  the amount (0 is allowed). An illegal move is a 409 with the stages
  named. Each move takes an optional note; a blank one is no note. Resolved
  and Cancelled stamp `closed_at`; Reopen clears it.
- **The case page** (`#/after-sales/AS-1001`): issue, products, resolution
  / amount / assignee (managers only), the stage buttons for the moves the
  case allows (each asks for an optional note), and a timeline of every
  event — opened, moved (from → to), edited (which fields), noted — with
  who and when. A Resolved or Cancelled case is read-only until reopened;
  the timeline still takes notes.
- **The list** (`#/after-sales`): five tiles (one per status, clicking one
  filters) counting every case and summing its amounts in USD — an RMB
  case converts at the ledger rate of the day it opened (v1.395.0) — a status select, a
  search over case id, sell order id, customer and issue, and a table with
  case, sell order (a link), customer, issue, units, resolution, amount,
  assignee, status and last update. A row opens the case.
- **Record only.** The amount is stored on the case and summed on the
  tiles; nothing moves stock back to a PO, changes the sell order's revenue
  or the dashboard's realized profit. Restocking a return is an inventory
  edit.
- **The money a case pays out is booked in Accounting** (v1.310.0). The case
  page's *Accounting* card lists its refunds with their net and *Record
  refund*; the refunds also show on the sell order's card. See
  [RMB Flow](#rmb-flow).

## Shipping

The Shipping page is a ledger of **inbound packages**: tracking numbers for
boxes sellers have shipped, moved by Shippo, each becoming a purchase order
when it arrives.  The system never buys a label.

- **Prepaid-label purchase was removed** (v1.157.0).  The ShipSaving-backed
  flow — rate quotes, buy, void, the label wizard, the per-PO *Shipping
  labels* panel, the seller-fill link (`/s/<token>`) and the label cost folded
  into a PO's other fees — never left the stub provider in production and is
  gone: routes, tables' readers, UI, i18n.  The `shipments` table stays in
  Postgres, unread.  `/api/health` reports `providers.tracking` only.
- **External labels** can be added with carrier detection, and a delivered
  package flows into creating a PO (v1.75.0).  The desktop page lists
  packages only — Order · Seller · Carrier · Tracking — and exports the same
  columns to CSV.
- **Adding a package requires its PayPal transaction ID** (v1.116.0). It is not
  paperwork: the ID carries onto the PO minted from the delivered box, and
  reconciliation auto-links a bank row to that PO on exactly this value — so a
  package added without one becomes a PO only a manager can reconcile by hand.
  Submitting without it is blocked by a dialog that names the one route a
  purchaser has, since the Payments page is manager-only: ask the manager who
  paid for the order. Dropping the payment screenshot still fills it for you.
- **Tracking is Shippo, driven by webhooks** (v1.102.0). A Shippo *test* token
  only tracks carrier `shippo`.
- Mobile label scan: look up, note, create a PO; managers get a Shipping tab
  (v1.95.0).
- **The Shipping page is unlisted** (v1.142.0): it left the desktop sidebar and
  the phone tab bar, because a tracking number is now pasted in the PO's own
  In Transit dialog, which creates the package already linked. The page still
  answers at `#/shipping`, and a PO minted from a delivered package inherits
  the package's source.  The purchaser's slot in the phone tab bar went back
  to Market in v1.145.0 (it had been Market until v1.80.0); managers keep
  Home · Orders · Capture · Profile.
- The phone Home card counts inbound packages from
  `GET /api/packages/inbound-counts` (v1.157.0; was `/api/shipments/…`).
- Owners get a default warehouse, and managers can create a package PO at any
  status (v1.85.0).

- **A package Refresh explains itself when tracking is off** (v1.125.0). It used
  to raise a blocking "Something went wrong" dialog carrying the backend's own
  `SHIPPO_API_TOKEN` message at whoever pressed it; both shells now say plainly
  that automatic tracking isn't switched on yet and the package won't update on
  its own.

> Tracking ships **dark until its keys are set** — `SHIPPO_API_TOKEN` /
> `SHIPPO_WEBHOOK_SECRET`. `/api/health` reports the provider mode so this
> state is visible from outside (v1.105.0).

## Payments and reconciliation

Manager-only; the sidebar's **Accounting ▸ Payments** (v1.317.0), beside the
RMB Flow. Links **Mercury and PayPal transactions to purchase orders**, to a
PO's commission, or to sell orders (v1.257.0). Everything the Business
Account paid lives here; the RMB Flow is for money that did not go through
it.

- **Guarded links and ignores, amounts in their own currency** (v1.539.0,
  RS-743).
  - Every amount on the page (row, drawer, transactions, rule preview,
    internal transactions) is printed in the payment's own currency: a EUR
    payment reads `−EUR 950.00`, not `−$950.00`.
  - The Link picker shows each candidate's difference from what the order still
    expects (its figure less what is already linked): *Exact amount*, *Within
    $1*, or *$221.19 over* / *short*. Candidates are ranked closest first; a
    transaction-id match stays on top. Picking one more than $1 off asks to
    confirm, naming both figures, and a short payment can be linked as a part
    payment.
  - A link raises a toast with **Undo**. Undo unlinks without leaving the
    auto-link tombstone, and empties the PO transaction ID the link filled in,
    if it still names this payment (`POST /:id/unlink` with `undo`,
    `clearOrderTxn`).
  - Ignore is no longer a hover button beside Link on the row; it is in the
    payment's drawer, and raises an **Undo** toast.
  - With no bank connected, the header shows *Not connected: Mercury, PayPal*
    (`/stats` answers `notConfigured`), Sync now says so as a warning instead of
    a green ✓, and an empty list says no bank is connected rather than
    *Nothing left to reconcile*.

- Transaction ingest with auto-pair and auto-link (v1.90.0), a background sync
  loop behind a manager-only API (v1.91.0), and a Payments page (v1.92.0).
  Search waits 200 ms after typing stops; filter chips apply at once
  (v1.179.0).
- **Payments and transactions** (v1.514.0, RS-711). Every Mercury or PayPal
  row is a **transaction** with a permanent `TX-<n>`, and every transaction
  belongs to a **payment**, `PAY-<n>`, which is what the page lists, links
  and totals. A payment's amount is the sum of its transactions that are not
  **passthrough**: money only passing through, counted once. A PayPal charge
  and the Mercury pull that funded it are one payment, the pull passthrough
  automatically, as are transfers not linked to an order. The sync puts a
  pair found in two payments back into one, and the tiles count each
  payment once at its total. Existing groups were filed when the
  release migrated: one payment per pair and one per lone row, so no PO's
  paid figure moved.
  - The first column is the Payment ID and links to `#/payments/pay/PAY-<n>`,
    the page pinned to that payment with its drawer open; `#/payments/tx/TX-<n>`
    opens the payment holding that transaction. A payment folded into
    another keeps its number as a pointer, so an old link still opens it.
    *Copy link* in the drawer copies the address; searching `PAY-<n>`
    or `TX-<n>` finds it exactly, and a bare number is still a text search.
  - **Add transaction** (drawer, v1.515.0) searches the other transactions
    by TX or PAY number, amount, payee or description, nearest in time and
    same amount first, and puts the one picked, with its pair if it has one,
    into this payment. It lists only what the payment can take: its link,
    owner, note and internal transaction must agree with the payment's, or
    one is empty. A lone value spreads to the whole payment. (Until v1.515.0
    this was *Add to payment…*, typed on the other payment's row.) Every
    transaction of a payment then carries its link, and it counts toward the
    PO's paid figure unless it is passthrough.
  - The drawer lists every transaction of the payment. Each one shows *Counts* or
    *Passthrough*, which a manager can flip or hand back to *Automatic*
    (never on a payment's only transaction, and never so that nothing in the
    payment counts; a transfer joined beside a counted transaction stays
    passthrough, v1.517.1), and
    *Remove*, which takes it, bare, into a payment of its own. A pair's two
    legs move together, so a payment that is one pair has no *Remove*;
    *Ungroup* still splits it, the Mercury leg leaving for its own payment.
  - A PO's and a sell order's payment ledger lists each payment once, with
    its PAY number as a link and its total.
- **A payment opens in a side drawer** (v1.515.0, RS-713), docked to the right
  like an RMB Flow entry. A row click opens it; nothing expands in the table.
  It shows the total, payee, date, owner and what it is linked to; *Link…*,
  *Group with…*, *Mark as transfer*, *Ignore*, *Add to internal…* and the
  owner; every transaction; any PayPal case; and the note. It reads its
  payment by PAY number, so it stays on a payment that a link or an ignore
  takes out of the filtered list. The row's own rail (Ignore, Group, Link…)
  still works without opening it.
- **Grouping by itself stays exact.** The sync pairs a PayPal charge with a
  Mercury pull only when the amounts match one for one; a split pull or any
  other match it can't be sure of stays on its own until a manager adds it
  with *Add transaction* (RS-713).
- **The table sorts by Date, Source, Payee, Amount, Owner or Status**
  (v1.401.0). A header click sorts the whole filtered list on the server, not
  just the loaded rows: descending, then ascending, then back to newest first.
  Amount sorts by size, so money out puts the biggest payment first. The sort
  is remembered while you are elsewhere, like the filters.
- **Internal Mercury↔PayPal transfers are classified out of the unlinked
  queue** (v1.93.0) by counterparty and Mercury kind rules (v1.94.0).
  A taught counterparty never takes a `PAYPAL *name` card charge (Mercury
  calls their counterparty "PayPal" too) or a leg that is already paired, and
  a pair links by its PayPal leg, so a payment PayPal funded by an ACH pull
  still links to its PO (v1.482.1).
- **Automatic pairing is stricter about what it guesses** (v1.198.3).
  - An amount-and-date pair needs the Mercury row to name PayPal (its card
    descriptor or counterparty), and a transfer pair needs the `PAYPAL;` ACH
    descriptor. Every real pair in production carried them.
  - A pair is made only when each leg is the other's sole candidate within
    the window. A same-amount row from months ago no longer blocks a fresh
    match forever.
  - Rows unpaired for 120 days stop being re-examined unless they are still
    pending.
- **Ungrouping a pair leaves the PO link on the PayPal leg only**
  (v1.198.3). It used to stay on both, so the PO's paid figure counted the
  payment twice. Migration 0152 groups PO-1383's two $2,800 legs, which had
  the same problem. The freed Mercury leg carries the same PayPal id in its
  description, so since v1.200.1 it is also kept out of auto-link; until
  then the next sync linked it straight back.
- **A payment in another currency is not reconciled** (v1.198.3). Every PO is
  in USD, so a non-USD row is kept out of matching, pairing and auto-link,
  can't be linked or grouped by hand, and shows a "EUR · not reconciled" chip
  in the feed. Every prod row was USD.
- **Ignore rules** (v1.177.0). *Ignore rules* in the page header keeps a
  manager-edited list: a case-insensitive "contains" match on counterparty or
  description, optionally pinned to one source, with a label. A saved rule
  ignores every open matching row now (the editor previews the count and a
  sample first) and every sync re-applies the set. Rule-ignored rows read
  `Ignored · <label>`; deleting or editing a rule gives its rows back unless
  another rule matches them; a hand Unignore on a rule-ignored row sticks. A
  rule-ignored PayPal charge still pairs with its trailing Mercury settlement,
  which is then ignored with it. Everything still unlinked from before
  2026-08-01 was ignored once, by migration, in the same release.
  - Since v1.539.0 (RS-743): a rule needs at least 3 characters (the editor
    and the API both refuse a shorter one); a payment with a dispute on any of
    its transactions, or still pending, is never ignored by a rule (a pending
    one is taken by the first sync after it settles); and the preview, the
    saved rule's *Ignored* count and the toasts all count payments, with the
    same predicate, so the preview equals what saving ignores. It used to
    count the display transaction only, and missed a payment that matched on
    its settlement leg.
- **The Mercury IO credit card is synced alongside checking and savings**
  (v1.176.0), so card charges appear, pending ones included. The card payoff
  from checking, like any move between our own Mercury accounts, is a transfer.
  The page does not show which account a row came from. Each account syncs
  from its own cursor. A card that `/credit` fails to list, or whose charges
  fail to load, is simply retried on the next run: checking and savings keep
  syncing, and payoffs stay transfers (v1.176.1).
- Unlinked transactions get **suggested matching POs** (v1.99.0).
- **A row links to one of three targets** (v1.257.0): the purchase order it
  paid (as before), that PO's **commission** — what the purchaser was paid,
  kept apart from what the supplier was — or a **sell order**, the money a
  buyer sent. *Link…* opens on three tabs; an incoming payment opens on
  *Sell order*, an outgoing one on *Purchase order*. The PO tab keeps its
  ranked suggestions; the other two list recent candidates (sell orders at
  Shipped, Awaiting payment or Done; POs at Ready to Pay or Done, with the
  purchaser's projected commission) and search by id, customer or
  purchaser, an exact amount badged and sorted first. A linked row reads the
  SO pill with the order's total, or the PO pill with a *Commission* chip. A
  commission link never counts toward the PO's cost paid — the Cost Payment
  ledger, the list's Payment cell and the payment-gap banner ignore it — and
  never fills the PO's transaction ID. A sell order's link reads by sign the
  other way round: money in is the buyer's payment, money out our refund.
  Unlink, group, ignore, assign and transfer treat every link alike, and
  grouping carries a sell-order link onto the sibling leg. A closed or
  archived sell order refuses the link. Money out can instead be filed as sell
  order fees, from each order's Fees card (v1.530.0): the row names the orders
  and what is left, stays in Unlinked until its shares reach its total or
  *Ignore* closes the rest, and can't be linked, marked a transfer or put in an
  internal transaction meanwhile. `#/payments/so/<id>` pins the page to
  a sell order with its net received; a pinned PO shows its cost and
  commission rows together, the net still the cost net.
- The queue **opens on money out**, and the Unlinked and Suggested tiles take
  the same direction lens as the rows beneath them, so the count and the list
  can never disagree (v1.114.1).
- A **linked row shows the PO's cost beside the PO id** (v1.117.0), so the
  payment and what it was meant to cover read on one line. The figure is goods +
  `other_fees` — the PO's cost as its own page states it, and what the bank was
  actually asked to pay.
- Since v1.115.0 a company-paid PO cannot be submitted without its transaction
  ID — which is the key auto-link matches on — so those POs arrive already able
  to reconcile themselves, instead of landing in the unlinked queue for a
  manager to match by amount and date. Since v1.150.0 the ID must also be one
  of the synced PayPal transactions, so a PO cannot leave Draft naming a
  payment this table has never seen.
- **The link is made when a human makes it, in either direction** (v1.118.0).
  Saving a transaction ID on a PO — on edit, on create, or on the draft PO
  minted from a delivered package — claims the matching transaction on the
  spot instead of waiting out the six-hourly sync, and records it as a manual
  link. Linking on the Payments page fills the PO's transaction ID and logs the
  fill against the manager. Neither side overwrites the other: a PO already
  naming a different transaction keeps it, and a typed ID claims only
  transactions nobody has linked, ignored, or deliberately unlinked.
- **A PO's payments have an address** (v1.138.0): `#/payments/po/<id>` opens
  the page pinned to that PO — a banner names it, the feed holds only its
  payment groups (an exact `orderId` filter, not the substring search), the
  first is expanded, and the tiles and filter bar step aside. The banner also
  says the net paid — the chip's figure — so the rows below, reversed legs
  included, can be reconciled against it (v1.138.4). The manager's own
  filters are untouched; "Show all payments" hands the page back as it was.
  The PO list's Payment cell is what links here.
- **Internal transactions** (v1.119.0) are records that group the bank rows of
  one internal movement — a Mercury→PayPal transfer, a card-funding chain — and
  carry a title and a **note**, the first user-written text a bank row has ever
  had. Reachable from Payments; a filed row leaves the unlinked queue and names
  its record. Their totals read a transfer's two opposite-signed legs as two
  real movements (so a transfer nets to zero) while a payment pair — the same
  money seen twice — still counts once.
  - **New internal transaction** opens a form (name required, note, and
    transactions to file) and saves nothing until Save; it used to write an
    *Untitled* record on the click. **Delete record** asks to confirm, saying
    its transactions stay as transfers (v1.539.0, RS-743).
- **A row states one verdict and offers one action** (v1.120.0). The Status
  column was folded into the Purchase order column — they answered the same
  question — so a row now reads a linked PO with its cost, a suggested PO with
  the gap between the two dates, `Transfer`, `Ignored`, or `Unlinked`, and the
  freed column is an actions rail whose primary button sits at the same place on
  every row. `Ignore` and `Not the same` appear on hover or keyboard focus
  rather than standing on every row at once; a device without hover keeps them
  visible. The expanded row's own actions — Group with…, Mark as transfer,
  Add to internal…, Unassign and their counterparts — are outlined buttons in
  one bar under a hairline (v1.138.1), in two groups: what the money is, then
  which record or owner it belongs to. The two that open a picker carry a
  chevron. A row with nothing to offer shows no bar.
- **`Link…` always opens the picker; the manager chooses the PO** (v1.133.0).
  Until then a row with a single confident candidate linked to it on one click,
  with nothing on the button saying so. Now every row's `Link…` opens the PO
  picker — ranked suggestions first under a "Suggested purchase orders" heading
  (with "showing X of Y" when the pool is capped), "Search results" once the
  manager types — and the link happens when they click a PO in it. Since
  v1.515.0 the suggestions are only there: each carries the chips the expanded
  row's list used to (best match, days apart, off by, seller, usual
  purchaser, already paid), and the list in the row is gone. `Not it` is gone; it
  existed only to escape the one-click path. A transfer row has no `Link…`
  (v1.331.1). The server refuses it, because the PayPal leg of the same
  payment is the one that links, so the button could only fail. *Not a
  transfer* in the expanded row is the way back.
- **Owner is a column** (v1.121.0), between Amount and Status — avatar and first
  name, full name on hover, a dash where nobody owns it. Owner and PO are
  mutually exclusive by constraint, so a linked payment shows its PO's owner
  instead, and the owner filter counts it under that member (v1.275.2).
  Assigning still happens in the expanded row, on unlinked payments only.
- **A payment with no PO can be assigned to a member** (v1.119.0), and the queue
  filters by owner or by Unassigned. Assigning deliberately does *not* resolve
  the row: a payment that needs explaining still needs explaining, it just has
  someone to explain it. Linking that payment to a PO clears the owner, since
  the PO is the answer the tag stood in for; a row filed under an internal
  transaction refuses the link instead, because a note is attached to it.
- **An assigned payment's suggestions are the owner's POs** (v1.151.0). The
  owner gates the amount-and-date pool, so the expanded row's suggestion
  block, the `possible PO` badge, the `Has match` filter and the Suggested tile
  all agree; an unassigned payment still sees every PO. A PO carrying the
  payment's PayPal transaction id is offered whoever owns it — an identifier
  on a PO outranks a guess about who paid — and the picker's typed search is
  never gated. Assigning or unassigning an expanded row refreshes its
  suggestions in place.
- **A payment can carry a note** (v1.136.0). The expanded row has a note box
  with Save and Clear; the collapsed row shows the note under the payee, and
  a caption names who wrote it and when. Search matches note text. A note is
  allowed on any row — linked, ignored, transfer, failed or reversed — because
  it explains rather than classifies, so no "unlink first" guard applies. It
  is stored on every leg of a paired payment, like the owner tag; when the
  sync pairs a noted Mercury settlement with its PayPal charge it copies the
  note across, so the note survives on the row the feed shows (v1.137.1).
  Grouping by hand spreads a lone note and refuses two different ones. 280
  characters.

- **A disputed payment says so** (v1.124.0). The sync reads PayPal's Customer
  Disputes API alongside the transaction feed, and a payment we have opened a
  case against carries a red chip, appears behind a **Disputed** tile and
  filter, and shows the case's stage (inquiry → claim → pre-arbitration →
  arbitration) with its dated history when the row is expanded. Only cases *we*
  filed as the purchaser: PayPal names no filer, but a transaction's sign is its
  direction, so ours always sit on money going out. Message threads and evidence
  are not stored — the page answers "where has this got to", not "what was
  said".
  - **A closed case ends on Closed** (v1.221.2). PayPal leaves the stage where
    the case was decided — nearly always the claim — so the ladder used to keep
    that stage lit after the close. A resolved case's ladder now runs on to a
    highlighted **✓ Closed** step; the stages it went through stay grey, and
    the ones it never reached are dimmed behind dashed bars.

- **Money that hasn't settled says so** (v1.127.0). Both providers used to drop
  every row that had not settled, so a payment in flight was indistinguishable
  from one that never happened — a $20,570 PayPal charge sat pending for
  fifteen days without existing in the ERP at all. Every state is now ingested
  and normalised across the two providers: **settled**, **pending**, **failed**
  (PayPal denied, Mercury cancelled/failed/blocked) and **reversed**. A row
  that has not settled carries a chip beside its source, and a settlement
  filter sits with the source and direction ones.
  - **Pending is chased.** It counts in the tiles, and auto-link claims it on
    an exact transaction-ID match so the PO stops reading as unpaid — it just
    says the money has not cleared, on the row and on the PO's payments ledger.
  - **Pending pairs like anything else** (v1.128.0). The common pending leg is
    the Mercury pull, reported days before it posts; holding the pair back
    until then showed one payment as two unlinked rows. A pending leg on either
    side is auto-paired, offered by the picker and accepted by Group. The group
    is badged *Pending* while any leg is, the settlement filter agrees with the
    badge, and the expanded row says which leg. A pair whose leg later *fails*
    lets go of it on the next sync — no tombstone — so the retried pull can
    take its place. Only failed and reversed legs never pair, and neither
    does an ignored one (v1.138.4); transfer pairing still wants both legs
    settled. The PO ledger reads the PayPal leg alone, so
    it says cleared while the pull is still pending.
  - **Failed and reversed are records, not tasks.** Out of the queue, out of
    every tile, no actions at all. Choosing one in the filter widens the tab to
    All, since asking for them from inside the queue would always answer empty.
  - **A reversed payment stops counting towards its order.** It stays on the
    ledger, badged, but leaves the PO's linked total. A PayPal payment we sent
    is never reversed this way (v1.333.1). PayPal's `V` on it means the seller
    was debited for a case. If money comes back to us, it arrives as a credit
    row of its own (`T1106` reversal, `T1107` refund), or on Mercury after a
    card chargeback. If the case goes against us, as PO-1399's did, nothing
    comes back. Until v1.333.1 this bullet said PayPal reverses a payment in
    place. No such record has ever arrived.
  - **A payment funded by eCheck shows up while it is pending** (v1.331.1).
    Transaction Search returns only balance-affecting records by default, and
    an eCheck affects nothing until it clears 3–6 business days later. Until
    v1.331.1 the payment and its `T0300` funding stayed out of the ERP for that
    whole time. All the manager could see was the Mercury `PAYPAL; ECHECK`
    pull, a transfer that can't be linked. The sync now makes a second pass for
    all records and adds each transaction the first pass missed, at its latest
    record:
    - pending, if it is still in flight;
    - failed or reversed, if it bounced or was voided;
    - dropped, if its latest record is settled. That is a hold that moved no
      money.
  - **A bank-funded payment leaves pending once PayPal settles it**
    (v1.333.1). For a direct debit or eCheck, PayPal's balance record marks
    the moment the money was drawn, stamped pending, and the settlement
    arrives later in a record outside the balance. The sync read only the
    first record, so seven prod payments sat pending for months, PO-1383,
    PO-1386 and PO-1411 among them, and held the sync window open back to
    July. A pending balance record now takes the status of its latest record.
    No money moves: pending and settled count the same towards a PO and in
    the RMB ledger.

> PayPal's Transaction Search lags ~3 hours. A fresh transaction missing from
> Payments is usually that, not a sync bug — check `last_refreshed_datetime`
> first. Since v1.127.0 the other answer is that it is **pending**: it is
> ingested and badged, not missing. A pending eCheck payment was the
> exception until v1.331.1. If only its Mercury `PAYPAL; ECHECK` leg is
> there, query with `balance_affecting_records_only=N`.
>
> **The two record modes don't line up.** With `N`, PayPal answers with one
> record per state a transaction went through, and matches each record by its
> update date. With the default `Y`, it returns one record per transaction,
> matched by the date of its balance record. That is the initiation date,
> except for a bank-funded payment, where it is the day the money was drawn.
> `outsideBalance` and `currentStatus` in `banktx/paypal.ts` reconcile the two.

> **The sync window is `cursor − 5 days`, plus the oldest row still pending.**
> The overlap alone would let a payment that stays pending for weeks fall out
> of every fetch and freeze its badge; a Mercury pending row has no posted date
> at all. Transactions that were already pending when v1.127.0 shipped needed a
> one-off cursor rewind (migration `0119`) — the overlap could never have
> reached them.

> Disputes are a **separate PayPal app permission** from Transaction Search
> ("Disputes" under App feature options). Without it every dispute call returns
> `403 NOT_AUTHORIZED` while the money keeps syncing — the Payments header says
> *"PayPal disputes not authorised"* rather than showing an empty list. Any
> other sync failure says *"PayPal disputes didn't sync"* instead (v1.125.1):
> the permission is the only cause an admin can act on, so a timeout that
> claimed to be one sent them to fix a setting that was already right.

> **A partial sync failure shows too** (v1.193.0). When part of a source fails
> while the rest syncs — Mercury's card list, or one card — the account keeps
> `sync_error` and the Payments header shows a red *"<source> didn't sync"*
> chip; `/stats` reports the stalest account per source rather than the
> freshest, so a healthy checking account no longer hides a stale card. Each
> account is also re-read 60 days back once a week so a late reversal is seen,
> and a row pending for over 120 days stops holding the fetch window open.

## RMB Flow

Manager-only, both shells (v1.310.0; named *Accounting* until v1.317.0).
The managers' book of money received and paid **outside the Business
Account**, kept in **RMB**. The company's own money is Payments' — the USD
bank, reconciled there — and both pages sit under the sidebar's
**Accounting** parent. This one records what moves through the managers'
hands — a supplier paid by Alipay, a purchaser's commission by WeChat, a
customer's bank transfer, a refund on a case. Entries are a record only:
they change no PO cost, sell-order revenue or case amount (the one exception
is who paid, below).

- **An entry** says received or paid, what it was for, how much, how
  (bank transfer, Alipay, WeChat Pay, cash, other), on what date and through
  which manager, with an optional counterparty and note and the payment
  screenshots that prove it. Entries are numbered `AC-1001`, `AC-1002`… from
  their own counter. The form no longer asks for a reference (v1.333.0); an
  entry that has one still shows it, and an edit keeps it.
  - **Fee** (v1.530.0) is money a sell order cost us. It asks for the order and
    a fee type, and shows the dollars the order will read. It has no expected
    figure, so no amount is suggested and the 2% check doesn't apply, and it is
    not counted as a receipt.
  - **The amount fills from the linked record or screenshot** (v1.345.0,
    RS-396). New entries open on the PO cost, what the purchaser earns
    (v1.427.1), or sell order's figure in its native currency. A CNY sale opened from its order
    still offers the remaining sale payment. Switching CNY/USD converts the
    amount using the entered or latest rate; without a known rate a nonempty
    amount cannot silently change currencies. Screenshot recognition runs
    before saving and can fill amount and currency. A manual edit is never
    overwritten by a late recognition result; buttons offer the linked order
    and each readable screenshot amount. Several screenshots are offered
    separately, never summed automatically. Removing the selected screenshot
    returns an automatically filled amount to the order value. Unclear
    currencies or unreadable images leave manual entry available and keep the
    screenshot for upload. Existing entries open on their saved amount.
  - **What it was for is the record it names.** Purchase and Commission name
    a PO, Sale a sell order, After-sales a case; Other names nothing. The API
    refuses any other pairing. The kind sets the direction — a sale is
    received, the rest paid — and the manager can flip it for a supplier's or
    a customer's refund.
  - **RMB is the book's currency.** An entry may be in dollars: it carries the
    CNY-per-USD rate it was booked at (the FX ledger's latest unless one is
    typed), every total counts it at that rate, and the dollars show beside
    it. An RMB entry needs no rate, so it never waits on the rate service.
  - **Dates are calendar dates as typed.** The page's "today" is the viewer's
    own, not the dashboard's Denver clock: the managers keeping RMB books are
    most of a day ahead of Denver. Any date up to UTC's tomorrow is accepted.
  - **Edits keep a history** — recorded, changed (which fields), voided,
    restored, with who and when. **Void** needs a reason and takes the entry
    out of every total and balance; **Restore** puts it back. Nothing is
    deleted. A draft PO deleted after money was booked against it leaves the
    entry on the book without its link, and its history names the PO. The
    record is part of what was signed off, so the delete clears a sign-off
    and moves the entry's version (v1.317.4).
  - **The phone's form shows every kind at once** (v1.413.1, RS-515): the kind
    chips wrap rather than scroll. On a touch screen the screenshot box reads
    *Tap to add a file*, as every attachment box on a touch device now does.
  - **Payment screenshots** (v1.333.0, RS-390). Each image is stored under
    the name the receipt OCR reads off it, `<date>-<method>-<amount>.png`,
    the same rename a PO's payment evidence gets. When the model can't read
    one, or no OCR key is set, the file keeps its own name. The rename never
    fails an upload. *Record entry* takes screenshots before the entry exists
    (pick, drop, or paste on desktop) and uploads them once it is saved. If
    one fails, the entry stays saved and a warning says to add it again from
    the entry. Each picked screenshot shows its receipt name as soon as
    the scan reads it, before the entry is saved (v1.398.0), and is stored
    under that name without a second read (v1.398.1). The drawer and the phone's entry screen add and remove them
    live; Review shows them read-only beside the figure. Adding or removing
    one is a history line and an Activity row (Added / Removed), and leaves
    the entry's version and sign-off alone: proof is not money. A voided
    entry's screenshots are read-only (migration 0205). Adding or removing
    a screenshot from Review's entry drawer refreshes the queue and the
    read-only evidence pane without a page reload (v1.344.1 on dev;
    v1.333.2 in production, RS-395).
  - **An entry's Paid by and its PO's payer are one value** (v1.317.0,
    migration 0199), kept in step both ways. *Paid by* is a person: an
    active manager, or on a Purchase entry the PO's own purchaser, who paid
    a self-paid cost or took the supplier's refund for it (v1.317.4). A
    payer deactivated since an entry was booked stays on it through other
    edits. The
    Business Account is never a payer here — its money is Payments'.
    - *PO → entry.* Whatever moves a PO's payer moves its live entries of
      that kind: the PO page's Paid by, a commission screenshot, a cost
      payer edited or handed off. The entry gets a *Paid by followed the
      PO* history line. Nobody on file leaves an entry as recorded. The
      sync is a database trigger, so no writer is missed. A move clears a
      sign-off on the entry, as an edit does (v1.317.2): see *What a
      sign-off covers* under review mode.
    - *The Business Account paid, so the entry goes.* When a PO's commission
      becomes company-paid (flagged on the PO, or a Mercury/PayPal row linked
      as the commission), or its cost flips to the company's account, its
      live paid-out entries of that kind are **voided** with the reason
      *Paid from the Business Account* and a *Voided: paid from the Business
      Account* history line; totals drop them. Unlinking the row or clearing
      the flag does not bring them back; **Restore** does, and an entry
      restored from that void is never voided by the PO again. One voided
      and restored by hand for another reason still is (v1.317.4). It
      catches up with the PO's person payer as it comes back (v1.317.3).
    - *Entry → PO.* Saving a Commission entry with Paid by X sets the PO's
      commission Paid by to X, with the PO's Activity line. Saving a Purchase
      entry with Paid by a person sets a self-paid PO's cost payer, except
      on a PO at Ready to Pay or Done, whose payer is settled as the PO page
      holds it (refused, v1.317.3). Two entries on one PO carry one payer.
    - *No paid-out entry for a PO the Business Account paid.* The form says
      so, with Paid by greyed and Save off; the PO's Cost Payment or
      Commission card says so in place of its Record button, with *Open
      Payments*; the API refuses. The flag or the link is undone on the PO.
      Money coming back (a supplier's refund, a commission clawback) is
      recorded as usual, and an entry restored there stays editable while
      its record, direction and Paid by stay (v1.317.3).
    - A PO picked for a Purchase entry carries its cost payer, and for a
      Commission entry its commission payer: the Cost Payment and Commission
      cards' Record buttons, on both shells, and the entry dialog's PO pick
      open on that payer. A payer picked by hand, or an entry being edited,
      is never moved by the record. The picker's PO line names the payer —
      *paid by Tim Wu*, or **Business Account**.
    - Entries written before the link were brought in line with their PO
      once: moved to the PO's person (*Paid by brought in line with the PO*)
      or voided when the Business Account had paid.
- **The book starts from the payers already on file** (v1.314.0, migration
  0196). A PO with a manager in Paid by is booked as a Paid commission
  through that manager, against the purchaser. It is the PO's projected
  commission in dollars at the FX ledger's rate for its day. A Done sell
  order with a payment receiver is booked as a Received sale through the
  receiver, against the customer, at the order's total in its own currency.
  - A commission is dated by its first screenshot or its move to Done,
    whichever came first. A sale is dated by the day it went Done. Both
    use China's calendar.
  - The method is the one the order's receipts agree on, read from the
    receipt rename's names, and Other otherwise. The receipts' amounts are
    not used: one transfer can cover two POs or carry the cost too.
  - Left out: a commission the company paid (on file, or a bank row linked
    as the commission), and any record that already had an entry.
  - Such an entry's history names no one: *Backfilled from the PO's Paid by*
    or *from the sell order's payment receiver*.
- **The page** (`#/accounting`, the sidebar's **Accounting ▸ RMB Flow**,
  beside Accounting ▸ Payments; the page-sub prints the breadcrumb).
  - Since v1.539.0 (RS-743): a USD entry's rate shows at 4 decimals, as
    stored (it read `@ 6.70` for 6.7038); the book's money columns read
    *Received (¥)*, *Paid (¥)*, *Balance (¥)*; and a record the book has paid
    only part of reads *Part paid: ¥X of ¥Y, ¥Z to go* in the muted tone, in
    the table and under the form's Amount. The red ! is kept for a book more
    than 2% *over* the record.
  - The period (the dashboard's chip, Oct 31, 2026 → today by default since
    v1.400.0; *This month* before) and the manager (all, or one) are the
    band's scope.
  - The period, manager and every table filter are remembered while you
    visit other pages and come back; a reload starts fresh (v1.399.0).
  - **The band** states the period as an identity: *Opening + Received − Paid
    = Closing*, with Received and Paid broken down by kind, the closing figure
    double-ruled. Under it, *Held by* gives each manager's balance on the
    closing date — received minus paid; below zero the company owes them. A
    name there scopes the page to that manager.
  - **The book** has Date (printed once per day), Entry, For (kind, the record
    as a link, counterparty, note), Paid by, Method, then **Received, Paid and
    Balance** columns: direction is the column a figure sits in. Balance is
    what the page's scope held after that entry, from its first entry on: the
    whole book with All selected, or that manager alone with one selected, so
    the newest row agrees with Closing (v1.427.0). The direction, kind, method,
    review, search and period filters hide rows without changing any balance.
    *Show voided* lists voided entries struck through.
  - A row, or `#/accounting/AC-1008`, opens the entry in a drawer: the record
    it is for (with that record's own figure and what the book has against
    it), every field, the history, Edit, Void and Restore. *Record entry*
    opens the form: direction, kind, a record picker searched by id or name,
    amount in ¥ or $ with the RMB it books as, date, method, Paid by (the
    Business Account or a person), counterparty, screenshots and note.
    Edit opens the same form with the entry's screenshots, which save as
    they are added (drop, pick or paste) or removed (v1.396.0).
  - **Order amount** (v1.406.0), between Method and Received, is the
    record's own figure in its own currency: what the purchaser earns on the
    PO (the commission, plus the cost with other fees when the purchaser paid
    it themselves; v1.427.1), the PO's cost with other fees, the sell order's
    total, the case's amount. When
    the whole book's total for that kind on the record is more than 2% off
    it either way (in ¥, with a dollar figure at the latest rate), each of
    the record's rows carries a red ! and prints both figures in red under
    the amount (v1.416.1). The
    form warns the same way while you type: a red line under Amount, and
    Save becomes *Save anyway*, which needs a second click (desktop and
    phone). An entry
    whose PO, SO or case was deleted stays in the book unlinked, and its
    Edit says so; an Other entry never had a record.
- **On the records** (managers only), an *Accounting* card shows what the book
  has against the record, what that comes to, the record's own figure and a
  Record button with the record already chosen:
  - the PO's **Cost Payment** tab (Purchase entries, net paid, the PO's cost ≈
    ¥ at the latest rate) and **Commission** tab (Commission entries, net
    paid, what the purchaser earns). Since v1.397.0 (RS-490) a manager's Cost
    Payment opens on a **RMB Flow | Business Account** switch, as Commission
    does: RMB Flow names the person who paid and carries this card; Business
    Account carries the Payments ledger, and since v1.403.0 a search that
    links a PayPal or Mercury payment to the PO (Cash is gone). A PO still
    saved as Business-paid asks for a Save before the card can record, and
    shows its RMB book read-only under Business Account. Moving the switch
    away and back keeps the person who paid (v1.398.1).
    Purchasers, the create pages and the hand-off keep the single Paid by
    select;
  - the **sell order**, inside its Payment card (v1.523.0; Sale entries plus its cases'
    refunds, net received, the order total in its own currency); a receipt
    starts on the manager of the order's latest one, and on a CNY order with the
    amount still owed;
  - the **after-sales case** (its refunds, net refunded, the case amount).
- **On the phone**, Home links managers to the RMB Flow screen: period chips
  (this month, last month, last 30 days, this year), a manager chip row, the
  period as a vertical sum with each manager's balance, an All / Received /
  Paid switch and the entries by day. `+` records an entry in a sheet; an
  entry opens on its own screen with Edit, Void and Restore. The phone PO
  page's Cost Payment and Commission folds carry the order's entries and a
  Record payment button.
- **Every entry is signed off by a manager who didn't write it** (v1.315.0,
  RS-350; desktop).
  - **Who writes, who signs.** The author is whoever recorded the entry, or
    later changed a field the sign-off covers. The author can't sign off
    their own version; any other active manager can, the entry's own manager
    included. Entries the 0196 backfill wrote have no author, so any manager
    reviews them. With one active manager, nobody can, and the strip says a
    second manager is needed.
  - **What a sign-off covers.** Every field but the note. An edit to any of
    them clears the sign-off, and so does a Paid by that follows its PO to
    another person (v1.317.2). The history line reads *Paid by followed the
    PO. Review cleared*, and the queue row and review card say *Paid by
    followed the PO*. Since v1.317.4 the manager whose save moved it (the
    PO page, a bank link, another entry) is the new version's author, so
    they can't sign their own move off. A purchaser's save or the bank sync
    leaves the author as it was. The entry then
    reads *Changed since review*, with the old and new value of each field,
    until someone other than the editor signs it again. A note-only edit keeps
    the review. A sign-off names the version the page showed, so an
    out-of-date page gets a 409 and re-reads. A void takes the entry out of
    review, and a restore brings it back To review. The reviewer can withdraw
    their own sign-off, which puts back the open question or the *Changed
    since review* it closed (v1.317.3).
  - **Query.** A reviewer who can't sign asks the author a question (up to
    280 characters). Where an entry has no author, the question goes to the
    manager whose money it was. The question stays with whoever it was asked
    of, even if the PO moves the payer later (v1.317.4). That person is
    notified, and the entry waits
    under *Queried* until they answer or edit it. An edit counts as the
    answer. The exchange stays on the entry until the next sign-off, and a
    sign-off closes an open question.
  - **Review mode** (`#/accounting/review`) is the PO's Review mode for the
    book: full width, no sidebar.
    - Tabs: *For you*, *Queried*, *Waiting on others* (your own entries) and
      *Reviewed* (the last 30 days). The queue runs oldest first and is not
      limited to the book's period.
    - A tally counts entries and yuan reviewed in the visit.
    - Each row's mark signs it off, as does Space. A row signed off here
      sinks under *Reviewed in this visit* with an Undo. ↑↓ / j k move,
      `q` queries, `e` opens the entry's drawer, `u` undoes the last action,
      Esc leaves.
    - The side panel shows the entry, then its checks:
      - the record's own figure against what the book has on it, at the FX
        ledger's rate for the entry's day: matches within 1% or ¥10; over
        warns, short only informs;
      - a dollar entry's rate more than 2% from the ledger's that day;
      - a look-alike live entry within 7 days (same direction, kind, amount,
        currency, method and record, or counterparty on an Other entry);
      - a Sale whose sell order has a live Mercury/PayPal deposit linked as
        its payment (*Also on Payments*, v1.317.4): that money is the
        Business Account's, and only what reached a manager belongs here.
    - Checks are hints, never gates. *Mark n reviewed* signs off in bulk only
      To review entries with no warning, after a confirm that lists them, and
      the server checks each one again. A long queue goes in batches of 200
      (v1.317.4).
  - **On the book:**
    - *Log* · *Review mode* (with what waits on you) · *Record entry* in the
      head.
    - A Review filter.
    - A Review column past Balance: the reviewer's first name on a tick, a
      dashed ring on your own entry, an amber loop when changed, a blue `?`
      when queried.
    - A *Reviewed* strip in the band, over the band's scope: entries and yuan
      reviewed, what is for you, queried and waiting on others. A period with
      every entry reviewed says so; there is no separate period sign-off.
  - **Elsewhere:**
    - The sidebar's RMB Flow item counts the entries and questions waiting
      on you, and the Accounting parent carries the count while folded
      (v1.317.3).
    - The entry drawer carries a Review card with the viewer's own actions.
      Its *Changed since review* comes from the server, worked out the same
      way as Review mode's (v1.318.1), and who may sign, ask or answer is
      one rule the API and both pages share.
    - Editing a reviewed entry warns that saving clears the review.
    - The history logs every sign-off, withdrawal, question, answer and
      clear. The phone shows those lines too, but has no Review mode;
      `#/accounting/review` opens the book there.

## Transfers

Internal stock movement between warehouses, with a manifest view and its own
status guard.

- **Units a committed sell order holds cannot be moved** (v1.191.0). A
  transfer may take only `qty − committed` from a line (committed = what
  Shipped and Awaiting-payment sell orders name); more is refused with a 409
  that says how many are free. Before, a partial move split reserved units into
  a clone the sell order's Done never touched, leaving phantom stock. The
  modal now caps each line at its free units and says how many are committed
  (v1.197.0).
- **Moving a whole line a Draft names asks first** (v1.197.0). The line goes
  out In Transit, so the draft can't be promoted until the transfer is
  received. The server answers 409 with the drafts, and the modal names them
  and moves only on "Move anyway".
- **Receiving a transfer restores each line's own status** (v1.193.0) — the
  `prior_status` its transfer recorded, Reviewing or Done — instead of
  promoting every line to Done; reopen accepts either. The transfer-orders list
  pages by cursor (`?limit=&cursor=`) instead of stopping at 200.
- **Confirm received asks first and takes a count per line** (v1.537.0,
  RS-745). Each in-transit lot is listed with an Arrived qty, preset to what
  was sent. A lot counted short lands what arrived and keeps the rest in
  transit, and the order stays Pending until everything is in. The transfer
  dialog flags a missing destination or a bad quantity inline instead of a
  second modal. Transfer dates use the app's shared format, and the printed
  manifest lists each lot (PO-x #n) with part # / serial, From, To and a
  Counted column, with shipped-from and received-at signature lines.

## Market values

Reference prices per part, readable and writable by managers, and reachable
over MCP.

- Paginated with infinite scroll (v1.12.0), sortable by clicking column headers
  (v1.67.0).
- **The expanded row shows no invented figures** (v1.258.5). It used to chart
  70% of each sell price as Cost beside real sales and list the average sell
  price nudged by a few percent under each price-source name, counting those
  as sources in its confidence note. It says "no cost data" and "no feed
  connected" instead, and counts only the team's own sales.
- A line can be priced while the buy can still change (v1.54.0).
- **Needs price, honest red, live max buy** (v1.537.0, RS-745). A *Needs
  price* filter lists the parts with no price; every sort puts unpriced parts
  after priced ones. Last paid is green on target, amber when a little over
  the max buy, and red only when the buy gave away more than half the target
  margin. The manual price dialog starts from the best known price and shows
  the resulting max buy as you type. The how-to banner can be dismissed per
  user and brought back.
- **A saved price moves its row at once** (v1.542.0, RS-756): the max buy
  and the last-paid tone follow the new price without a reload. At 1440 the
  columns fit the screen, every header reads whole and the trend % stays on
  one line.
- **eBay sold low** (v1.525.0, RS-727): the lowest price per single unit among
  eBay US sales of the last 30 days whose title names the part, before
  shipping, linked to the sale. A lot counts at its price divided by its units
  and is left out when the title doesn't make the count clear, as are for-parts
  and damaged items and accepted offers with a hidden price. A sale stops
  showing once it is over 30 days old. The sales come from CompSniper, weekly
  or as often as its plan allows. It never feeds last price or max buy. From
  v1.507.0 to v1.524.1 the column held eBay asking prices instead.
- **Phone Market value cards** headline the sell price that Max buy is
  computed from (the last price, else the average sell), labelled and shown
  to the cent. When an average sell price exists and differs, the expanded
  card lists it too (v1.377.3). The SKU name wraps onto as many lines as it
  needs, so a RAM card shows its full spec: rank, speed and part number
  (v1.395.1). Under the name each card shows the part number and when the
  SKU was last updated, without tapping to expand (v1.395.2).
- **Five feeds write `last_price`**, each tagged in the event's source: the
  scraper and MCP connectors (`scraper:`/`mcp:`), a manager's manual entry
  on the Market page (`manual:`), a sell order reaching Done (`sale:<order>`,
  except parts it already synced, v1.428.0),
  and a price-list import on the Market page (`import:<email>`, v1.247.0).
  A fifth is a sell order's Sync to Market at a chosen percent (`bid:<order>`,
  v1.414.0). From v1.138.3 this was a save following a vendor price import, off
  from v1.297.0 to v1.401.x. The Activity page shows the source per row; the
  Market page shows only the price and its age.
  - **The scraper's push** (`POST /api/market/values`, bearer
    `market:write`) works on a part that has no price yet (v1.329.1). Until
    then, a part auto-tracked from a PO made the whole batch fail, so no
    scraper price had ever landed. The push also sets the trend arrow to the
    change since the scraper's previous push, as a percent; a part's first
    push reads as flat.
- **Import prices from a spreadsheet** (v1.247.0, managers, desktop). The
  manager drops an `.xlsx`, and only its Part Number and Unit Price columns
  are read. The preview shows current → new price and max buy for every part
  already on the Market list. It lists the rows it skips: unknown parts (no
  row is created), blank or 0 prices, prices in a currency other than dollars
  or yuan, and an earlier row for a part listed again. One click records the
  rest, with the file name as the event note, and each part's max buy follows
  its new price.
  - **Dollars or yuan** (v1.286.0). A **Prices in** USD / CNY (¥) switch,
    USD by default, sets what an unmarked price is in. Flipping it on the
    preview re-reads the same file. Yuan convert to US dollars at the FX
    ledger's latest rate (Settings → FX), rounded to cents. The preview shows
    the yuan under each converted price, plus the rate as `1 USD = N CNY
    (source)`. A price that names its own currency keeps it whichever way
    the switch is set, so a `Unit Price (USD)` column is never converted and
    a `¥` cell in a dollar list is. A yuan price under half a cent counts as
    no price. Apply writes the USD prices the preview showed.
  - **Reading the sheet** (v1.247.1, shared with the bid import): a Unit
    Price column wins over another price column (List, Last) and an Ext. or
    Total one is never read; 型号 wins over a row-number 编号; hidden tabs
    and a merged title row are passed over; a second header further down a
    tab starts a section read by its own columns; a decimal comma reads as
    one (`12,50` is 12.50). A row's currency comes from its cell, the cell's
    format, the column header or the tab name, in that order. 美元 reads as
    dollars, and so does a bare `$`, but not HK$ or a format's `[$€-407]`
    (v1.286.0). 元 marks yuan only on its own (单价（元）, 300元), not inside a
    word such as a 电子元器件 tab (v1.291.1). The Market import skips a row
    marked in any currency but dollars or yuan.
  - A list with more than 5,000 matched parts is refused at the preview, the
    same cap the apply holds, and the apply writes the whole list in two
    statements (v1.247.1).

## Activity and audit

- **Manager-only Activity page** unioning four ledgers — `order_events`,
  `sell_order_events`, `inventory_events`, `ref_price_events` — into one
  reverse-chronological register (v1.37.0), filterable by area, action, person,
  date range and free text. Raw kinds normalise to one vocabulary so query and
  labels can't drift.
- **The Accounting book is the fifth ledger** (v1.315.0, RS-350).
  `accounting_entry_events` joins the union as the *Accounting* area, with a
  darker ink stripe. A row names its entry and opens it, and reads the change
  in the book's own words: fields, yuan, the question's text. The action
  filter gains *Reviewed* and *Query*. The area travels in the address
  (`#/activity?area=acct`), so the book's *Log* button lands filtered. The
  table is append-only by trigger from 0197, like the other four. A row
  nobody made says what did it in the person column, as the entry's history
  does: *Paid by followed the PO*, *Voided: paid from the Business Account*,
  or the backfill (v1.318.1). A diff names payers who have left too.
- **A tab gets only the areas it can draw** (v1.318.1). The page sends its
  list (`areas`), and the server leaves every other area out of the rows and
  the counts. An area a later release adds never reaches a tab still open on
  an older bundle, which in v1.317 crashed on opening an Accounting row.
- Loads as you scroll (v1.38.0), and "Open record" opens the record
  (v1.51.x). Since v1.534.0 the page is the one scroller: the
  register grows with its rows under the pinned filter deck, where it used to
  scroll inside a box under a page that scrolled too.
- **Readable words for every change** (v1.534.0). The detail's
  *What happened* names each raw kind (`manager_changed` reads "Manager
  changed"; a kind added later reads as words until it has its own), changed
  fields are named in the reader's language, a PO stage move reads "Reviewing
  → Ready to Pay", and a change of manager or purchaser reads as the
  sentence the PO's own history uses.
- **Statuses and price sources in words** (v1.542.0, RS-756). An inventory
  status change reads in the reader's language ("在途 → 已完成"), a sell order's
  in its own words, and a price row says where the price came from ("set by
  hand", "imported from a file", "from sale SO-4005", "synced from sell order
  SO-4005") instead of `manual:<email>`.
- Member/permission changes are **absent** — they write no audit rows
  anywhere today.

## Home

What is waiting on the viewer (v1.350.0). `/` on both shells. An unknown
path said nothing and showed Home until v1.534.0; now it says
*Page not found* with a link Home, and a page the viewer's role doesn't open
lands on Home with a toast naming it ("Inventory › Stock isn't open to your
role."). A page typed without the `#` (`/analysis`, `/settings`, any page
root) opens that page instead of Home or the edge's 404. Any other plain path the shell is handed (a dev server, a stale cache) says
*Page not found* too (v1.542.0, RS-756). The money figures moved to Analysis, below. One request,
`GET /api/home`, scoped by the effective role, so a manager previewing as a
purchaser gets the purchaser's Home over their own work. Every count reads
the predicate of the page it opens. Home re-reads on returning to the tab and
every two minutes.

- **Purchasers:**
  - A count of their POs at each stage, Done included in full, as the list each tile opens shows it (v1.367.2).
    Each count opens the PO list filtered to that stage (`?stage=`).
  - Their open POs, drafts first and then the longest-waiting. Each row
    gives the stage, the days in it (amber at 3, red at 7) and what it is
    waiting for: a draft's missing hand-off pieces (the hand-off's own
    blocker list), the box's ETA or exception, a pickup, the manager's
    review, or the commission payout.
  - Their packages that are moving or need a hand, in the inbound-counts
    buckets.
  - Commission owed (Ready to Pay) and paid in the last 30 days.
  - Client follow-ups due or due this week.
- **Managers:**
  - Tiles for arriving today or tomorrow, packages needing a hand, POs in
    review, purchaser edits to check, commission to pay, sell orders to sign
    off, unlinked payments out, cash flow to add (v1.486.0), and RMB Flow
    for them. Since v1.534.0 a tile at zero is left out, and with
    all of them at zero one line says nothing is waiting.
  - The review queue, oldest first, with box-check progress, open AI findings
    (error and warn) and who has it, plus unacknowledged reverts. It has the
    wide column, with My actions and Inbound beside it (v1.534.0;
    in the narrow one it was cut off at 1280). A purchaser's open POs have
    the wide column the same way.
  - Inbound packages, problems first, then by ETA; pickups in transit are
    counted too.
  - Money to move: Ready to Pay and its commission, sell orders awaiting
    payment, unlinked payments, disputes. Since v1.486.0 (RS-620) it also
    lists the **manager payments with no cash flow**: a self-paid PO's cost
    whose Paid by is a manager (not its purchaser), with no live RMB Flow
    purchase entry and no linked bank row, and a commission a manager paid,
    with no live commission entry. The viewer's own come first, marked *You*.
    Each row opens Accounting filtered to that PO and kind. The phone shows
    it as one row that opens Accounting.
  - The sales pipeline: drafts (connector-made ones counted), Packing
    progress, and the Shipped / Awaiting payment orders this manager has not
    signed as they stand.
  - The side queues: after-sales, transfers, new web submissions.
- **Days in a stage** come from the newest stage move in `order_events`. POs
  carry no stage-changed column.
- **On the phone** the same highlights are compact rows. They link only where
  the phone has a screen.

## Analysis

The money dashboard, at `/analysis` (it was `/dashboard`, the home page,
until v1.350.0, and that path still resolves). It is called Analysis
everywhere: the sidebar, its title, Home's *Open Analysis* button and the
phone (it was also "Team dashboard", "Team numbers", "Team performance" and
"Your numbers" until v1.534.0). A purchaser's opens on all time,
since the first record; a manager's on the last 30 days. It is one page: the managers'
second tab, the stock snapshot, was removed in v1.498.0 (RS-667) in favour of
Inventory ▸ Data. On the phone it is the Numbers screen, opened from Home.

Per-role. Purchasers see projected profit from their own Done POs (v0.1.10).

- **Every sale counts, costed or not** (v1.258.5). A manual sale line — sold
  with nothing on the shelf — and a line whose PO source was since deleted
  used to fall out of revenue, the order count, the chart, the category
  rollup and the contribution cards, so the sell-orders screen showed Done
  orders the dashboard did not. Revenue and counts now include every line;
  cost, profit and commission are summed only where a PO line exists to
  price them, and the gross-profit tile says how many sales, and how much
  revenue, carry no recorded cost. On the contribution cards such a sale
  sits on the no-purchaser row, the no-supplier row's twin. The phone's
  profit sparkline keeps a loss period on the chart, with the zero line
  drawn when there is one.

- **The money reads the right facts** (v1.198.0):
  - A sale belongs to the day its sell order became Done
    (`sell_orders.done_at`), for the tiles, the chart and the contribution
    cards. Until then it was dated by `updated_at`, which a later note,
    attachment or archive moved. A reopen and a second Done keep the first
    date (v1.312.1).
  - A manager's realized cost and profit count a negotiated lot price: a
    $950 lot sold for $150 is a $800 loss, the same figure the PO page's
    Realized column shows. Commission stays on the line costs, because the
    lot price never enters commission.
  - A purchaser's projected figures are over the PO as bought, so selling
    part of a line no longer lowers the commission they were shown.

- **The reporting window is two calendar dates in the business time zone**
  (America/Denver), chosen on the desktop by a chip with presets (last 7 /
  30 / 90 days, this month, year to date, last 12 months, all time, or a
  custom pair of dates) or by dragging on the month strip under the page
  head: drag across it for a new window, drag the band to move it, drag a
  handle to resize it, to the day, with the date under the handle while
  dragging. Every tile, the chart, the contribution cards and the phone's
  ranking re-scope to it. `GET /api/dashboard?from=YYYY-MM-DD&to=…`;
  the `?range=` presets still resolve to the same dates, and `ytd` means
  since 1 January (it was 365 rolling days). The phone dashboard stays on
  the last 30 days (v1.146.0).
- **Two charts: Cash in and out, and Profit on what sold** (v1.534.0; one Cashflow chart from v1.146.0, and a profit-only weekly chart
  before it). *Cash in and out* puts sales in above the baseline and
  purchases out below it; *Profit on what sold* draws the gross profit as
  bars, a loss in red below the line. Each says its date basis under its
  title: for a manager, sales and profit on the day each sell order was Done
  and purchases on the PO date; for a purchaser, their reviewed POs on the
  PO date. One chart had drawn the profit line over spend bars dated
  differently, which read as a loss. Day, week or month buckets follow the
  span (overridable) and are clipped to the window, so each series sums to
  the tiles.
- **Three contribution cards** — Cost, Sell orders, Profit — say who drove
  each figure: cost by supplier, purchaser or category; sales and profit by
  customer, "sourced by" or category. Each lists every contributor, largest
  first, with its share of the total; past eight rows the list scrolls inside
  the card with the header pinned, so the three cards stay level (v1.149.1;
  before it the server kept the top seven and folded the rest into a
  "Remaining" row). Cost is the
  PO header total — goods plus other fees — over **every PO past Draft** (In
  Transit, Reviewing, Ready to Pay, Done), the same figure as the chart's
  purchases-out bars; money is committed when a PO is submitted, so the card
  is wider than the phone ranking's Total cost, which counts a PO only once
  commission is owed (v1.147.1; v1.146.0 used the ranking's rule). A
  mixed PO shows as "Mixed" under Category. The Sell orders total is the
  revenue tile and the Profit total the gross-profit tile, so a sell line
  with no inventory link is in neither; their "Sourced by" tab credits each
  sold line to the purchaser whose PO supplied it — purchasers never create
  sell orders, which is why the tab is not called Purchaser (v1.147.1). Each
  card states what it sums in a line under its title — realized wording for
  managers, "your … / projected …" for purchasers — because the Cost card
  and the leaderboard beside it count different sets of POs (v1.149.2). A
  purchaser sees their own POs by supplier and category only (v1.146.0).
- **The purchaser ranking lives on the phone dashboard only** (v1.149.3): the
  manager's "Top contributors" and the purchaser's "Your rank" cards. The
  desktop's full-width "Contributor leaderboard" table — sort toggle, category
  toggle, Orders / Total cost / Revenue / Profit / Commission columns — was
  removed at Jinhu's request, since the tiles, the chart and the contribution
  cards state the same figures with a reporting window. The ranking itself is
  unchanged: purchasers by the total cost of their POs in the selected range —
  goods total plus other fees, the figure the PO pages call "Total cost" — or,
  on a toggle, by the commission those POs earned (`?lb=cost|commission` on
  `GET /api/dashboard`, cost by default; v1.141.0, ranked by projected profit
  from v1.0.1). Both lenses count a PO from Ready to Pay on, when its
  commission becomes owed (v1.132.0), sold or not. A purchaser sees every peer's rank but
  only their own money, so the ranking is computed server-side.

## Oversight extras

- **Leads and Monitors: not connected, empty and filtered** (v1.535.0).
  - **Not connected.** A monitor whose service doesn't answer shows one card:
    what the monitor does, who can connect it, and where to go next. This
    covers Monitors ▸ Reddit, the Facebook fleet tabs and an empty WeChat
    page. The card never names an env var, scope or script.
    - Reddit ▸ Settings stays usable under the card, so the redditapis.com key
      can be saved before the tracker is connected.
    - The fleet card links to Account pool, which works without the fleet.
    - The WeChat card links managers to Settings ▸ Connectors.
    - The eBay "not set up" line and the Facebook chats Telegram setup read the
      same way. The Telegram fields are now **App ID** and **App hash**.
  - **Empty lists.** Each says why it is empty and offers one action:
    - Reddit Pool, My leads, Team and Buyer network tell "nothing imported
      yet" apart from "every seller is claimed". Managers get Import a
      harvest. My leads no longer sends you to an empty Pool.
    - The account pool offers Import or Clear filters.
    - Cities offers Add city.
    - Website leads separate never received, nothing new and filtered out,
      with Show all leads.
    - Facebook chats offer Show every chat.
  - **Filters.** The fleet table and the account pool open on **All** (they
    opened on Healthy and Available, which hid everything when those were
    empty). The pool's legend gains an All chip.
    - Website leads, fleet Tasks and the Facebook chats use the same
      dot-and-count filter chips as the rest of the fleet.
    - The chats page drops its third column until a chat is open.
  - **Fleet Tasks.** Start the round now and Search a city now stay disabled,
    with the reason and a link to Cities, while no city or item is enabled.
  - **Plainer fleet words.**
    - Analysis stages keep their code locations in a hover tip.
    - The cohort report's method notes fold under "How these are counted".
    - "Reached HEALTHY" reads "Reached healthy", and "Arm" reads "Engine".
    - The engine line and the minutes note are reworded.
  - **Website quotes.** The form's codes read as words ("Within 30 days",
    "Wipe the drives"). Reply is the primary button, with Mark contacted
    beside it. Triage saves status and note together with one Save.

- **Tracker** — admin page and API proxy for the Reddit listing monitor, with a
  fleet status filter and infinite scroll (v1.64.0, v1.65.0).  In the sidebar
  it is **Monitors ▸ Reddit** (v1.207.0). Since v1.283.0 it has the Facebook
  fleet page's layout: a Live / Stale / Dead legend whose counts filter the
  workers table, a **Recent matches** aside beside the table, and a **From a
  post to an alert** card with Poll, Evaluate and Notify stages. Subreddits
  are edited under Poll and alert rules under Evaluate. Since v1.284.0 the
  proxy forwards `/matches` and `/stats`, so the aside lists matched posts
  and the stages show post counts (collected, matched, alerted; waiting,
  rejected and oldest waiting under Evaluate). Since v1.287.0 those counts
  cover the posts discovered in the past 24 hours, not all time. Oldest
  waiting and the failed list still look at every post. If either read
  fails, that part shows a dash or a note.

  Since v1.316.0 the page has the Facebook page's tabs: **Fleet**
  (`/tracker`) and **Prompts** (`/tracker/prompts`, the card below),
  and the title follows the tab. Since v1.346.0 (RS-398), a third tab,
  **Workflow** (`/tracker/workflow`), holds the **From a post to an alert**
  card with its stage counts, subreddit editor and model picker. Since
  v1.386.0 (RS-464), Evaluate shows the live prompt read-only (base prompt
  plus enabled rules) where the rule editor was; prompts change through a
  trial on Prompts. Since v1.481.0 (RS-614), Evaluate also has an editable
  **Stall alert**: the minutes posts may wait unjudged before ops are paged
  (default 60, 0 is off).
  Since v1.493.0 (RS-630), it has two more: the **Output cap**, the most
  output tokens one verdict may use (default 4096, 256 to 32000), and the
  **Low-credit alert**, the OpenRouter balance in dollars under which ops are
  paged before evaluation stops (default 5, 0 is off). Against a tracker too
  old to know them, both read "—" and can't be edited.

  Since v1.495.0 (RS-631), while posts arrive by the redditapis.com webhook,
  the tracker keeps that vendor's monitor on the enabled subreddits itself:
  adding, enabling, disabling or deleting a subreddit under Poll reaches the
  monitor within a minute, where an operator ran `pnpm redditapis sync`
  before. The subreddit table then shows each one's subscription
  (*Subscribed*, *Subscription pending*, or *Subscription refused* with the
  vendor's reason on hover) in place of the poll status, its second column
  reads **Last post**, and the Poll stage's *erroring* count is the refused
  ones. A bar above the table says whether the monitor is in step and when
  it was last checked, or the tracker's last error, with **Sync now**
  (`POST /api/tracker/subreddits/vendor-sync`).

  The redditapis.com key is pasted on the **Settings** tab (v1.527.0, RS-731;
  managers only, `/api/tracker/secrets/redditapis_key`):
  it is tested against the vendor, stored encrypted in `tracker_secrets`,
  pushed to the tracker, and shown again only as its last four characters,
  with Remove and Retry sync as on Settings ▸ AI models. Remove is refused
  while the tracker polls by webhook (v1.511.9, RS-701), since the webhook needs
  the key; switch the poll source to Reddit first. Without a key the
  tracker's sync idles, and Poll and Status say so with a link to Settings.

  The **Status** tab (v1.527.0, RS-731) says whether the monitor is working.
  It lists what is wrong now, then the redditapis.com monitor's own health,
  read every 5 minutes (RS-730): running or stopped, subreddit feeds live,
  posts delivered, failed and withheld in 24 hours, and how much of the
  plan's subreddit limit is used. Below are live workers, posts waiting to be
  judged and alerts sent, and each enabled subreddit's feed. **Check now**
  asks the tracker for a sync and a fresh reading. A subreddit whose feed the
  vendor is behind on also says so under Poll and counts as *erroring*. The
  tracker sends the same trouble to the ops Telegram group (*Reddit ·
  Workers*): a stopped monitor at once, feeds behind for 30 minutes, more than
  10 failed deliveries in a day, and health that can't be read for 45 minutes.
  A tracker older than the sync
  shows the page as before. The nightly prod→dev copy empties the key.
  Fleet shows the worker legend, workers table and recent matches.
  The workers toolbar matches
  the Facebook one. A search box on the left finds a worker by id or role,
  across the whole fleet rather than the rows scrolled in: while a search is
  typed, the table loads every worker the status filter allows in one
  request (the tracker's cap is 500) and filters them in the browser. On the
  right, a summary reads workers, posts in the past 24 hours, alerts,
  subreddits watched and rules on. *Clear filters* resets the search and the
  legend together.

  Since v1.291.0, a **Which prompt is better** card scores every prompt
  version by its leads. A lead is an alert someone reacted to with anything
  but 👎.
  - For each version it shows posts judged and flagged, buyer leads as
    "x of n", and the dev chat's 👍 and 👎.
  - It covers 7 days, 30 days or all time.
  - While a candidate prompt is on trial, the card sets its verdicts against
    the live prompt's on the same posts. It warns until 20 posts are
    labelled.
  - Managers start, edit, end and promote trials there. Promoting switches
    the rules off, because the candidate was judged without them.

  Since v1.295.0 the Evaluate stage shows the live model as a chip and a
  manager can change it there, as a free-text OpenRouter id. The fleet
  switches within a minute. The proxy opens only that one tracker setting;
  the base prompt and the rest stay behind it. Since v1.298.0 that field and
  the trial dialog's model field pick from OpenRouter's catalogue, with each
  model's price per million tokens and context size. The list holds only
  pinned models that can return the strict JSON the evaluator asks for. Since
  v1.310.1 both fields save only a model the list holds. A typed id it lacks,
  or a model without strict JSON output, is refused, because the evaluator
  can't read a prose answer. The ERP backend fetches the
  catalogue (`GET /api/ai/models`) and keeps it for an hour. Since v1.474.0
  both fields are a provider dropdown and a model dropdown, so the evaluator
  can run on Claude or OpenAI directly as well as through OpenRouter. After
  v1.475.1 a provider can be picked there only when the tracker itself holds
  a key for it (one saved on Settings ▸ AI models that reached it; since
  v1.479.0 the tracker reads no key from env), as the tracker reports through `GET
  /api/tracker/llm-keys`. An older or unreachable tracker counts only pasted
  keys it confirmed. When the tracker still refuses a model for want of a
  key, the dialog shows its reason under the field.
  - Since v1.292.0, each version is labelled *verdict first* or *reasoning
    first*. That's its response schema. The tracker has asked for the
    reasoning first since RS-312.

  Since v1.362.0 (RS-413), a fourth tab, **Analytics** (`/tracker/analytics`),
  covers 24 hours, 7 days or 30 days:
  - **Tiles:** alerts sent, the share of them buyers reacted to as a good
    catch (any emoji but 👎), missing posts, time from post to alert, and
    cross-posts held back.
  - **Chart:** alerts and good catches by hour or day.
  - **PM demand:** a tracker worker counts the buyers who commented "PM" on
    each post once it is a day old. A memory post with 5 or more PMs and no
    good-catch reaction is *missing*, and the tab lists each one with the
    prompt's reason for rejecting it. PM figures cover the same span a day
    earlier.
  - **Per prompt version:** judged, flagged, good and 👎, and PM recall.
  - **Per subreddit:** posts, memory posts, alerts, good-catch rate, average
    PMs and missing.
  - **Missed leads** (1.384.0): the missing posts, the per-subreddit table and
    the other posts buyers wanted sit in their own card under the rest. Each
    column title sorts, and each table scrolls past 520px under a pinned
    header.

  The same release made a listing cross-posted to several subreddits, or
  reposted within 72 hours, alert once. The other copies are held back as
  duplicates and stay out of Recent matches.

  Since v1.370.0 (RS-428), a fifth tab, **Seen** (`/tracker/seen`), shows who
  read the buyer alerts of the last 24 hours:
  - **Tiles:** alerts sent, how many someone saw, and how many people in the
    alert group read any.
  - **People:** everyone in the alert group (and anyone who read an alert and
    then left), with how many alerts each saw and when they last read one.
    Since v1.370.2 (RS-430), "saw x of n" counts only the alerts sent to that
    person's own chats.
  - **Alerts:** each alert with the names of the people who read it, out of
    the people in that alert's chat (v1.370.2).

  Telegram gives read receipts only to the user account that sent a message,
  never to a bot. So when the tracker's api has a Telegram user session
  (`TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_USER_SESSION`), buyer
  alerts go out as that account. If that account can't send to a chat, the
  bot sends there instead. The bot still gathers reactions and sends the
  dev-chat reviews. Without the session, the bot sends everything as before,
  and the tab marks those alerts *no receipts* and explains why.
- **WeChat market** — **Monitors ▸ WeChat** (`/wechat`, v1.312.0), managers
  only. memtrade, a tool on the office Mac, reads the team's WeChat trading
  groups and builds a daily memory-module report for each calendar day in
  China time (`Asia/Shanghai`), midnight to midnight, 16:00 → 16:00 UTC
  (since Dec 7, 2026; the ERP followed in v1.518.0, RS-717). Older days keep
  their own windows: midnight to midnight ET (v1.489.0) and 08:00 → 08:00 ET
  before Nov 29, 2026. A day carries its own date (v1.488.0), so today's date
  is the day in progress at any hour. memtrade names a day by the midnight
  that ends it, and the push routes convert. The page shows a day's window in
  China time and the hour chart from its midnight.
  It pushes each day here after its run just past midnight China time and again whenever it
  redoes a day; a push replaces the whole day. The ERP only stores and shows
  it: nothing feeds Market values or any order.
  - One report day at a time, picked from a dropdown or with the arrows.
    The newest is `/wechat`; `/wechat/<date>` links to one day.
  - Since v1.316.0 the page has the Facebook fleet page's layout. Two tabs,
    **Price board** and **Groups**, each with a count, sit under the title;
    the tab holds across a change of day. Above the board, a legend of
    memtrade's supply reads (Short, Tight, Balanced, Loose, Glut) counts the
    lines in each and filters the board to one; the counts follow the line
    family, *Priced lines only* and the Refine chips (v1.318.0), not the
    search. The board's toolbar puts
    the search first and a summary on the right: buyers, sellers, trade
    posts and groups with messages, with the change in buyers and sellers
    against the day before on hover. Its foot carries the shown/total line
    count and the report's window. The four KPI cards are gone.
  - Since v1.318.1 the search works as on the fleet pages: every term, in
    any order and across name, spec, code and part numbers (`ddr5 64g`),
    highlighted on the board. The tabs are links, and the Groups tab rides
    the address (`?view=groups`), so a reload or a copied link opens it.
  - Claude's market notes, **Most wanted** and **Most offered** (the specs
    with the most buyers and sellers) sit in an aside beside the board, or
    above it below 1190px (v1.316.0). Clicking a spec shows it on the
    board, clearing the supply filter and turning *Priced lines only* off
    when the spec has no price (v1.312.2), and clearing the Refine chips
    (v1.318.0).
  - The **price board** lists every line by brand & code (三星 64G 5600 DM0),
    by spec (64G 5600) or by part code (32G DM0). Since v1.318.0 the brand
    and the DDR generation have columns of their own; before, brand & code
    lines sat under brand header rows and the generation sat under the
    module. Brand & code lines sort brand-first. Spec and part-code lines
    have no brand, so their boards show *Generation* alone. Each line shows the bid (buyers) and ask (sellers) median
    with its tax basis, how many traders quoted and their range, a bar of
    both sides' ranges with the spread or a crossed market, buyers and
    sellers, memtrade's supply read (short to glut), and each median's
    change against the day before. Changes and spreads compare one tax
    basis only: a 含税 and a 未税 price are never set against each other.
    Search and *Priced lines only* filter it. A quote with no brand reads
    *No brand given* and sorts last, whether memtrade wrote 未注明 or
    nothing (v1.312.2).
  - **Popular** (v1.532.0, RS-740) is the RAM of the past 30 days as a word
    cloud, DDR5 and DDR4 on pages of their own (`?view=popular&ddr=ddr5`). The
    30 days end on the newest full day, whatever day the address names, and
    the tab has no day picker (v1.533.0, RS-741); it remembers the generation
    last used. A word is one module: brand, short code, capacity, speed, rank,
    and server or desktop/laptop (*PC*). Its size is the number of different
    people who posted it, or only buyers or sellers; each person counts once.
    Blue is mostly buyers (60% or more), green mostly sellers, black balanced.
    Pointing at a word shows its counts with the middle bid and ask in the one
    price basis most traders used, from the last seven days only, and its
    traders per day as bars, a day with no report left as a gap; a click keeps
    that open. Each module is *Rising* or *Falling* when the last seven days
    have at least a quarter and two more (or fewer) different traders than the
    seven before, else *Steady*; **List** shows it as a sortable Trend column
    (v1.533.0). The cloud holds up
    to 60 modules with two or more people, in blocks by brand; **List** has
    every module and sorts.
    - A full part number in a post wins over what the post says. A missing
      detail is filled only when at least three people stated it for that code
      and capacity in the last 30 days and nine in ten agree; otherwise the
      post counts under its code as *some details not stated*, without a
      price. A module missing only server or PC is a group of its own, with
      its speed, rank and prices, marked *server or PC not stated*. Two part
      numbers that disagree settle nothing; the post's own word is used.
    - 4DRx4 and 4Rx4 count as one rank, since traders write the same module
      both ways (v1.532.1); a stacked 2S2Rx4 is not 2Rx4. A rank the ERP can't
      read is kept as posted.
    - Tax-included, approximate and currency-less prices, and those for faulty
      or factory-new modules, count toward popularity but not toward a price.
      The foot lists all of these but the currency-less ones.
    - The foot says how many modules had three or more buyers with a usable
      price in the last seven days.
    - The ERP reads this out of the posts into `wechat_ram_quotes` when a
      day's last posts arrive; a loop after boot and then hourly does any day
      not read under the current rules. Until then the day says its ranking
      isn't ready yet.
  - A **Refine RAM** panel on the board (v1.318.0) is the inventory page's
    panel of chips: Generation, Speed, Brand (brand & code only), Capacity,
    Device (Server/PC) and Rank, each chip with the lines it would show.
    Chips are OR within a row and AND across rows. Each row counts under the
    other rows' picks, *Priced lines only* and the supply legend, not the
    search. A pick nothing matches any more stays, at 0, so it can be
    unpicked. Picks hold across a change of day and of board; the toolbar's
    *Clear* and the panel's *Clear all* drop them.
  - Opening a line lists its posts, newest first and up to 100: who, what
    price and quantity, the raw line, which groups and how many copies.
    *Bids* and *Asks* ask for each side's own newest 100 (v1.312.2).
    Under them (beside them before v1.316.0) are the bid and ask medians
    over the last 30 report days,
    drawn in the one tax basis most of them were quoted in (v1.312.2), and
    every price by tax basis. Since v1.326.0 the chart has a price scale and
    a date for each day, and draws the board's ladder for each day: each
    side's low-to-high quotes as a bar in its own lane, bid left and ask right,
    with the median on it. A dashed bridge crosses days a side wasn't quoted,
    and each side's latest median is labelled. Hovering or focusing a day
    (←/→ to step) shows both sides' medians, trader counts, ranges and the
    spread, plus a price quoted only in another basis.
  - A group with no name shows its id, and a sender with no display name
    their WeChat id (v1.312.2). A link to a date that can't exist reads as
    no report for that day.
  - A banner says when memtrade fell back to its rules for a day (Claude
    was unavailable), when only part of a day's posts arrived, and repeats
    memtrade's own warnings. Since v1.458.0 each of memtrade's warnings has
    an **Acknowledge** button, and since v1.459.0 an acknowledged warning is
    gone from the page for everyone. Acknowledgements are kept by the
    warning's text, so a re-run that repeats a warning keeps it acknowledged
    and a new one shows.
    **Groups read**, on the Groups tab since
    v1.316.0 and always open, lists each group's messages that day and
    marks the ones joined in it.
  - **Re-run** (v1.363.0) beside the day picker, and *Re-run with Claude*
    in the rules banner, asks memtrade to redo the day: after Claude was
    out, say. The ERP can't reach the office Mac, so the request is queued.
    memtrade polls every minute, claims it, reruns the day, pushes it as
    usual and reports back. The page shows *Queued*, then *Re-running*, and
    reloads the day when it's done. Since v1.459.0 the banner steps through
    *Asked*, *Picked up by memtrade* and *Redone and sent* with their times,
    and says when memtrade last checked for work. The ERP records every
    check (`/push/reruns/claim`). When there has been none for 5 minutes,
    the banner and the header chip (*Waiting on memtrade*) say memtrade has
    stopped checking, as when its scheduled jobs on the office Mac break. It says so when Claude was still out
    and memtrade fell back to its rules again, and shows memtrade's error
    when the run failed. A second click joins the open request. A claim
    memtrade doesn't finish within 2 hours is marked failed, so the day
    can be asked for again. memtrade claims and finishes with the same
    `wechat:write` token (`/push/reruns/claim`, `/push/reruns/<id>/finish`).
  - **Run now** (v1.487.0) asks memtrade for the report day still in progress,
    read up to the minute memtrade takes the request. Re-run only redoes a
    stored day, so the day in progress has no
    report. Run now gives "<today> so far". The
    button shows while that day isn't stored or is still partial, and it opens
    the day. The day then carries a *So far · through <time> ET* chip, until
    memtrade's 00:05 ET run replaces it with the full day. The ERP takes a
    re-run for a date it hasn't stored only when that date is the day in
    progress. memtrade reads to the cut-off once it adopts the claim's
    `untilNow` (`docs/handoffs/memtrade-run-until-now.md`). Until then, a day
    whose window ends after its push still reads as partial.
    Since v1.489.13 the button posts no date: `POST /api/wechat-market/run-now`
    runs the day the server says is in progress, and the page goes to it
    (`GET /days` also answers `today`). A partial push never replaces a day
    stored in full: it is refused with `409 day_complete` and its Run now is
    closed as done. A Run now memtrade claims after its day ended is handed
    over as a plain re-run of the whole day. On a day read so far, the
    *Buyers & sellers* card and the board summary show no changes in counts
    against the day before, and the MCP tools add a `note` saying a partial
    day's counts are not comparable; price changes stay. A warning of any
    length can be acknowledged.
  - **Activity** (v1.459.0, `?view=activity`) shows the groups' history up to
    the selected day. *Messages per day* covers 14, 30 or 60 report days,
    marks days memtrade flagged, and opens a day on click. Above it, the
    day's messages, groups with messages, trade posts and buyers/sellers
    against the median of the 7 days before. *Trade posts by hour* charts
    the day's buy and sell posts by the hour they started (ET) and shades
    stretches of 3 or more quiet hours. It counts trade posts, because
    memtrade sends only the day's total of all messages. *Group activity*
    is a group × day heatmap, busiest groups first, shaded by quintile,
    with each group's last day with messages; a gap of 2+ days shows in the
    warning colour.
  - **Buyers & sellers**, **Market mood** and **Most active traders**
    (v1.472.0, RS-599). Above the board, *Buyers & sellers* sets buy against
    sell for traders, posts and units (each trader's largest figure per spec
    line, summed, with how many posts gave a figure: most give none, so it is
    a floor), with the change against the day before on hover; splits the
    traders into buy only, both sides and sell only; and counts new buyers
    and sellers (not seen on that side in the 30 report days before).
    *Market mood* is Claude's read of each post's tone: bullish (急收, 加价,
    缺货, 涨价), bearish (急出, 清仓, 甩货, 特价, 降价) or neutral, one vote per
    trader (their latest post). It shows the index, (bullish − bearish) ÷
    voters × 100, leaning at ±20, on a gauge, the three counts, each side's
    split and the urgent posts. The board has a *Mood* column with each
    line's index, an opened line lists its mood counts, and a post that
    isn't neutral or is urgent says so. *Most active traders*, in the aside,
    ranks the ten busiest buyers or sellers by posts, with their specs,
    groups, units, mood and whether they trade both sides. On the Activity
    tab, *Buyers, sellers and mood* charts both sides' traders and the mood
    index per day, with units on hover. memtrade computes all of it; a day
    it pushed before then says so instead of showing zeros, and the mood
    needs the day re-run.
  - **Settings** (v1.458.0), a further tab (`?view=settings`), edits the
    prompt memtrade gives Claude to write the market notes. It shows
    memtrade's built-in prompt (`prompts/summary.md`, which memtrade
    reports on each run) until a manager saves another, says who changed it
    and when, and *Use built-in prompt* goes back. memtrade asks for it
    (`POST /push/settings`) before writing a day's notes, re-runs included,
    and uses its own if the ERP can't be reached. The notes keep only
    "- " bullet lines, so a prompt has to keep asking for a list.
  - The push (`/api/wechat-market/push/*`) takes a Bearer token with the
    `wechat:write` scope from a service client a manager creates under
    Settings → Connectors. The day comes first, then its posts in batches
    of 500. Since v1.312.2 the day's push answers with a `pushId`. A batch
    that names an earlier one is refused (409 `day_replaced`), so a batch
    left over from a run the day has since replaced can't land in the new
    one. Timestamps must be ISO 8601 with a zone, as `toISOString()` writes
    them.
- **Coordinator** — the Facebook fleet, reached from **Monitors ▸ Facebook**
  in the sidebar (v1.207.0), managers only. Since v1.263.0 the Fleet tab
  shares the Account pool tab's chrome: a status legend (Live, Stale, Needs
  attention, Offline) whose counts filter the table; a workers table that
  fits beside a **Recent activity** aside of the same height (latest sweeps,
  listings, session backups, workers gone silent and open checkpoints, rebuilt
  from the timestamps the coordinator serves; since v1.349.1 it stops at 560px
  and scrolls) — login, region, status with
  its reason, session days left, and since v1.266.0 the worker's **Today**
  (a 24-hour strip in its region's time zone: when the sweep started, how far
  it got, the now tick, the estimated end while it runs, the next scheduled
  start when nothing has run, and a hatched day for a worker that is down,
  with "start–end · local time"), its **Searches** against the day's budget
  (enabled phrases × cities × daily runs; amber once met, "—" when its
  monitor does not count searches) and its **Posts** (listings freshly
  reviewed today, and the week's alerts); the summary line adds the fleet's
  new posts today. Since v1.268.0 the row's subtitle carries the worker's
  reported build next to its region, and the fold per row shows only the
  worker's cities (each with its alerts). Since v1.271.0 a city chip there
  and on the worker page is green only once the worker has searched that
  city today, in its region's time zone; the rest stay grey (v1.271.3: a
  facade that does not report searched cities falls back to green for a live
  or stale worker). Since v1.281.0 the Worker, Status, Today, Searches,
  Session and Posts headers sort the table (click: descending, ascending,
  back to fleet order; Today sorts by last heartbeat, and unknowns stay at
  the bottom either way). Since v1.283.1 the Status cell shows the worker's
  last heartbeat age under its chip, the beat that status is judged from.
  Since v1.285.0 Recent activity also lists every status change the
  coordinator logs: went stale, went offline, is reporting again, reported
  for the first time, needs attention (with the reported state, such as
  Session expired) and is healthy again. Each is dated when it happened and
  its dot shows the status it moved into; the worker page's History lists the
  same for one worker. Against a coordinator without the log, the aside falls
  back to the old "stopped reporting" line. Since v1.300.0 the table shows
  at most 15 workers. The rest scroll under its pinned headers, so neither
  the table nor the aside grows past that. Since v1.309.0 the table has one
  row per worker and no dividers. A **Proxy** column after Worker shows the
  port and exit IP (or *VM's own IP*), and under them the exit city and state.
  The ISP is in its tooltip. A worker whose exit IP another worker also uses
  is marked *shared*, and that tooltip says to keep their cities and sweep
  times apart. The column sorts by port, with the VM's own IP last, so each
  pair sits side by side. With no sort, rows keep the fleet document's order.
  The search box matches the port, exit IP, city and state. (v1.303.0 to
  v1.305.0 grouped the table by city, then by city and proxy, then by proxy.)
  Since v1.319.0 (RS-365) a proxy is **DEAD** once more than 4 distinct
  accounts have failed behind it: an account fails when it leaves a worker on
  that proxy as Problem or Retired (Assign's "where does the old one go", the
  weekly check, an edit or retire). The column shows a red DEAD chip, or
  "n failed" below that, counted across every worker that dials the proxy.
  Assign refuses a worker behind a DEAD proxy before anything reaches it (the
  dialog says so and keeps Assign off), until a manager presses **Revive** on
  a worker's page, after swapping the IP; the count then starts again. The
  worker's page also lists **Accounts used**: every pool account it has
  signed in with, newest first, with the proxy it went out through, from and
  until, and how it ended (on now, returned, Problem, Retired, moved to
  another worker, removed). Stints from before v1.319.0 come from the pool
  ledger and say "proxy not recorded", so they do not count toward DEAD.
  Since v1.432.0 (RS-556) DEAD is **Exhausted**, and it follows the IP: the
  count is of accounts failed on the IP the port exits from now, and it blocks
  the whole fleet. Add to fleet and Change proxy list an exhausted port disabled
  and refuse it, Assign refuses it, and no worker can claim a slot on it, so a
  slot whose lease lapses waits. An account already running there keeps
  running. A manager rotates the IP in Decodo; the next check (within 5 minutes,
  or Check now) reads the new IP and the port is usable again with its count at
  0. Revive stays on the homelab worker's page for a false alarm. **Accounts
  used** is grouped by IP since then: each IP the worker has gone out through,
  the one it is on now first, with every account on that IP from any worker,
  its port, its failed count and a status: **Active**, **Exhausted**, or
  **Deprecated** once the port has rotated off it. A stint the kept checks
  don't cover (14 days) stays under "IP not recorded" with its port, and its
  failures still count against the port's current IP unless the port has moved
  since. The worker's History still shows only its own stints.
  Since v1.320.0 (RS-366) a row there unfolds into the account's
  **timeline**, newest first, across every worker it was on: each login the
  workers attempted for it (Login success — session restored / password /
  finished in Watch, Login failed, Checkpoint, Locked by Facebook, timed out,
  no result), with its trigger (at start-up, Re-login, cookie restore, token
  refresh…), the worker and the time to the second, plus what the pool did
  with it (added, assigned and by whom, taken, returned, moved to Problem and
  why, retired, removed). A run of identical logins, such as a worker failing
  at every restart, is one line with its count and time range, and the head
  sums the logins that succeeded and failed. Logins come from the
  coordinator's login ledger through the fleet console's `/v1/logins`
  (the facebook-tracker release after 0.13.12); a row names the account by uid, or else belongs
  to the account that was on that worker when it started. Against an older
  console the timeline shows the pool's events and says logins will follow.
  Since v1.332.2 (RS-389) it says *some logins may be missing* when one of
  the workers didn't answer, or when a worker's ledger (its newest 500 logins)
  doesn't reach back to when the account went on it. *The fleet console did
  not answer* is kept for when no worker answered. A timeline that failed to
  load is asked for again the next time its row unfolds.
  Also since v1.332.2, a fleet document that can't be read no longer blocks
  Assign. The DEAD check then goes by the proxy the worker's last account went
  through, and the new stint's proxy is left unrecorded.
  Since v1.321.0 (RS-367) the worker's page is two columns from 1190px up:
  the card, Open checkpoints and Accounts used on the left, and **History**
  beside them from the card's top, as tall as they are and scrolling its own
  list (below 1190px it stacks underneath). History tracks everything known
  about the worker, newest first: its status changes, checkpoints and latest
  search, listing and backup as before, each pool account signing on and
  leaving (with how it left), and every login the worker attempted, whichever
  account it was for, marked with that account's # and folded into runs.
  Against an older console it says logins will appear once it is updated. A worker's Today strip uses
  its own sweep times, from the config it runs, so a worker that shares an IP
  and sweeps at its own hour shows that hour (facebook-tracker 0.13.8). And a **From a search to an alert** card that walks the
  pipeline as the code runs it — search, result cards, the title gate before
  any page is opened, the cached page visit, the keyword gate with the
  description, the already-notified skip, the AI rating with its unit and
  score gates, the coordinator's dedupe and the Telegram topic — with each
  stage's code, its settings (code constants are marked as such), the item
  phrases, keyword rules and prompt, and
  today's fleet-wide count for every stage. Workers count searches, cards
  seen, title and keyword passes, real page visits, new listings and fresh AI
  verdicts; the coordinator counts what it takes in and the Telegram alerts
  actually sent (v1.264.0). Each stage that reads a setting (search, result
  cards, title gate, keyword gate, AI rating) has an **Edit** form for those
  settings, prompt and rubric included. A save goes through the fleet
  console into every worker's config. Workers pick it up between jobs and
  start a sweep, and deploys keep the saved values (v1.265.0). The sweep time is shown and typed in US Eastern and stored as the workers'
  UTC (v1.287.1); the fleet's default is 09:00 Eastern (facebook-tracker
  0.13.5, 06:00 before it). The phrase and keyword lists show one item at a time, as chips. The
  keyword gate shows two lists, a green **Include** (a listing must mention
  one) and a red **Exclude** (any one drops it). Each list is one flat field
  of keywords: no "or" between chips, an AND/NOT rule as one expression chip,
  and every count counting keywords rather than config lines (v1.288.0). The
  title gate shows both lists too, since with the title prefilter on a card
  needs an include keyword in its title; with the prefilter off its Include
  list is dimmed, and a save from the title gate sends both (v1.289.0). A
  repeated term is outlined. An include keyword an exclude keyword always
  catches is struck through, and its tooltip names the exclude keyword: an
  exact copy, or a word that merely starts with it, since `ram` drops
  `ram stick` too (v1.289.0). Editing is by chip (× to remove, Enter or paste
  to add), with a text fallback. In read mode, **+ Add keyword** opens the
  stage's Edit with that list's input focused. Opening Edit, either way, or
  switching to text leaves the card and both fields the same height: the ×
  is a corner badge on hover, so no chip moves (v1.289.1). A **Try a listing** box on the
  title and keyword gates puts each item's verdict on its tab (passes, which
  exclude keyword drops it, that no include keyword matched, or that the page
  is opened anyway). Under the tabs, the typed title and description are
  shown with every Include word marked green and every Exclude word red for
  the selected item, and every chip the listing holds fills in its list's
  colour (v1.289.0). It uses the unsaved draft while editing. Save stays off
  until something changed, and leaving a dirty form asks first (v1.270.0).
  The eye
  on a row is the one way to a worker's page, `/fleet/worker/<worker>`: its
  Facebook login and user id, vault account and stored secrets by name,
  session expiry, browser and backup, proxy (since v1.278.0 its URL without
  the login, and the exit IP and city a lookup through it finds — RS-281),
  cities, pacing, session file and build, its open checkpoints (capture, Watch, Mark resolved) and its recent
  events, and the actions — **Watch browser**, **Re-login** and **Assign
  account**. Since v1.275.0 the worker's login comes only from the account
  pool (RS-276): the dialog lists the available pool accounts that have a
  password (search by #, UID, e-mail or batch; 2FA, cookie age and batch
  shown) and assigning one sends its login to the worker the same way the
  pool page does — vault written with password login allowed, Re-login
  queued, account marked Fleet. Since v1.281.2 the account's UID goes with
  the login, and it picks the device the worker presents: the same browser
  identity on any worker, never the previous login's (facebook-tracker
  0.11.0, RS-292). Since v1.281.3 it also sends the `datr`/`sb` from the
  account's pool cookie (never its session), so a login with no device yet
  starts on the one it was made in (facebook-tracker 0.12.2, RS-293). Since
  v1.290.0, when the account's cookie is its own (its `c_user` matches), the
  Assign seals that whole cookie as the worker's session and has the worker
  restore it — logged in with no password login and no 2FA, on the account's
  own device — and queues a password Re-login only when there is no usable
  cookie; a restored session that Facebook has since expired still falls back
  to the password login on the worker's own (facebook-tracker 0.12.5, RS-308).
  Since v1.291.1, a fleet that won't seed the cookie (a console older than
  0.12.5 answers 404; a cookie without `xs` is refused with 422) gets the
  password Re-login instead of a failed Assign.
  Since v1.308.0 the account's access token (the `EAA…` the pool stores from
  v1.307.0) travels to the worker too: when a restored or seeded cookie session
  lapses, the worker tries to mint a fresh one from the token — inside its own
  proxied browser, with no password and no 2FA — before falling back to the
  password login. The token is handed over on demand and audited, never counted
  against the password budget, and a successful mint is recorded as a
  `token-refresh` login (facebook-tracker 0.13.10/0.13.11, RS-338). **A caveat
  found in live testing:** Facebook only mints web-session cookies from a
  *first-party / SSO-capable* app's token (it refuses others with
  `OAuthException` 100). The purchased-pool tokens are valid Graph tokens but
  are not first-party, so for them this step always falls back — the **cookie**
  remains the real browser-login path, and the token is kept for its Graph-API
  value. The step is in place for a first-party token.
  Since facebook-tracker 0.13.0 a wall a worker hits mid-sweep — a checkpoint,
  captcha, block or disabled notice on an ordinary Marketplace URL, which the
  selectors read as an empty city — is named by a decision model
  (`RS_PAGE_CHECK_MODEL`), filed here as an open checkpoint with a screenshot,
  and parks the worker on CHECKPOINT or CHALLENGE_CAPTCHA, searching nothing,
  until the page moves on; clearing it in Watch lifts it within a minute
  (RS-311). Since facebook-tracker 0.13.1 that screenshot sits on the
  coordinator's data volume and survives a redeploy, and a checkpoint whose
  file is gone offers no thumbnail rather than a broken one (RS-315). Since
  facebook-tracker 0.13.4 a decision model pre-screens every listing before
  the LLM reads it, in shadow: its reject / maybe / buy verdict is logged
  beside the LLM's and nothing is skipped until `RS_PRESCREEN_ENFORCE` is
  turned on (RS-319). Since facebook-tracker 0.13.6 a listing alerts once
  across the fleet. Before, every worker that saw it alerted it: 50 of 122
  alerts from 10-12 to 10-20 were repeats. Now a worker claims the listing
  from the coordinator before sending, and only the first claim sends. A
  delivered listing alerts again only below the price it was alerted at. The
  card's coordinator stage says so since v1.301.1 (RS-329). If the
  worker already holds a pool account,
  the dialog asks where that one goes — back to Available, to Problem (still
  naming the worker) or Retired — with no default, and both moves land
  together. A worker without a vault account gets one named after it. Until
  then (v1.259.0) the login, password and 2FA secret were typed into a
  credentials form. The data is the rs-console facade's
  `/v1/fleet` document, checkpoints, review stats, alert hits and prompt
  through the manager-only `/api/coordinator` proxy; without the proxy's
  credentials the tab says so and the rest of the ERP is unaffected
  (v1.140.0). While that data loads, the table, the activity aside, the
  legend counts and the stage counts show skeletons shaped like their content
  (v1.267.0). Since v1.272.0 a worker whose config the console holds also
  has **Edit cities**. Cities come from the regions or are typed as a
  Marketplace slug or numeric id, with a name and radius. A city another
  worker already searches is amber, because it would alert twice. Each city
  links to its Marketplace page so a wrong slug can be caught, since Facebook
  otherwise searches the account's own area in silence. Saving writes that
  worker's config only, and it searches the new list from its next run
  (RS-275). Since v1.274.0 the same dialog sets **how often each city is
  searched** (RS-277). The coordinator ranks a worker's cities by alerts sent
  plus alerts reacted to over a window (30 days by default). The top 20% are
  searched 3 times a day, the next 20% twice and the rest once, and a city
  with no alerts in the window is never promoted. Each city row shows its
  alerts in the window and an Auto / 3× / 2× / 1× pin. A collapsible **Ranking
  rule** sets the percentages, the counts and the window for every worker.
  The worker's `start_at` times are its slots: a city is searched at most
  once per time, so the tiers take effect only once the search settings list
  two or more times (the dialog says so with one). A city's chip shows `3×`
  or `2×` when it is searched more than once a day, and the hover names the
  count and whether it is pinned. Saving restarts no sweep: workers ask the
  coordinator for their plan before each one. Pacing still lives in
  `fleet.toml`.

  **The city queue.** Since v1.328.0 (RS-379) the Fleet tab opens with
  **Today's round**: the city queue workers can pull their cities from
  (facebook-tracker 0.13.14, RS-372) instead of walking their own lists.
  - **The board.** It has one mark per city for each search item, in the
    order the round runs: searched today, being searched now, still due, not
    due yet, and one hatched count for the cities still on a worker's own
    list. Under each item a sentence gives the counts, or says the round is
    done. A **Cities** table names each queue city's state, time and worker.
  - **The lede.** It says how many workers pull, how many are enrolled but
    still run a monitor older than 0.13.14 (they keep their lists until
    redeployed), and how many search their own lists. It also states the
    stored rules: once a day per item, up to 6 h of searching per account,
    within 8 h of each start time.
  - **Everyone at once.** **Move every worker to the queue**, or **Send every
    worker back to its own list**, asks for confirmation first and says how
    many still run an older worker.
  - **The workers table.** An enrolled worker carries a **Queue** chip by its
    status (amber "needs update" when its monitor never asks). Its Searches
    ring counts minutes of searching against its budget, and its fold adds
    the cities the queue handed it today.
  - **The worker page.** It has a **City queue** row: in the queue or not,
    minutes used, cities handed out, the city being searched now, or
    quarantined when its searches find nothing where other accounts find
    listings. Its cities row reads **Home cities** when it is enrolled.
    **Move to the queue** / **Back to its own list** moves one worker, and is
    disabled, with the reason, for a worker on an older monitor.
  - **Older consoles.** Against an older console none of this shows.

  **Starting the round now.** Since v1.334.0 (RS-393, facebook-tracker
  0.13.18), the round card has **Start the round now**, so a manager need not
  wait for the workers' start times.
  - **The confirmation** says:
    - how many workers start searching within a minute;
    - which enrolled workers run an older worker and start at their usual
      time;
    - for each item, how many cities are due: those not searched in the last
      2 hours;
    - when the round ends (8 hours later), and that the usual start times
      still run.
  - **Once started**, the lede reads "Started by … at …, runs until …".
  - **The board's due cities** follow the started round's rule.
  - **Before the workers are redeployed** onto 0.13.18, the button wakes no
    one and says so.

  **The city log.** Since v1.331.0 (RS-385, facebook-tracker 0.13.17), every
  city a worker searches is logged from its start to its end.
  - **The worker page's City log card.** It covers the last 24 h, one row a
    city:
    - when it ran and for how long;
    - the city and the item;
    - searches, cards, opened, AI-reviewed and alerts;
    - the outcome: **Finished**, **Searching now**, **Stopped** with the
      reason (a wall and its kind, logged out, paused, cut short, an error),
      **Given back** (the worker restarted, or parked in a checkpoint or an
      expired session), **Expired** (the worker went silent), or **No word
      since** a time.
  - **A row's steps.** A row opens to its steps, each timed to the second:
    - handed out by the queue, and why: a city it searched lately or another
      city (a coordinator worker's home city too; ERP workers have none since
      v1.374.0, RS-439);
    - started, and how many searches were planned;
    - each search's phrase and what it found;
    - each alert, with the listing's title linking to Facebook, its price and
      its score;
    - the end.
  - **Older workers.** A worker on an older monitor reports no start or
    finish. Its rows are added up from its searches and say so.
  - **One city's log.** On the round card, a city's name in the **Cities**
    table opens that city's last 24 h across every worker and item.
  - **Older consoles.** Against an older console the card and the city links
    show nothing.
- **Fleet recovery (v1.349.0, RS-400)** — the backend fences worker requests
  when the pool's owner changes. Hosts confirm a stopped container before its
  replacement reclaims the same account; repeated rollout commands and lost
  replies do not cause another replacement. Finished or released lease attempts
  count against the day's budget, split at midnight (an Eastern day since
  v1.391.1, RS-476; a UTC day before). Lost city checks retry
  and late results cannot undo a removal or override. An account's all-zero
  searches quarantine it only when another account found cards in its cities;
  a successful probe or manual release resets the evidence. Since v1.371.2
  (RS-433) a probe is written only while a worker runs the account, and a
  waiting probe is cancelled once none does, so the Queue no longer shows
  probes nobody can take. Heartbeats renew
  worker tokens without another browser login. Worker shared secrets come from
  the Cloudflare Worker's FLEET_WORKER_ENV on its claim-only surface; deploying these
  changes still requires the separate owner-approved cutover.
- **Fleet claim hardening (v1.354.0, RS-406)** — a key missing on the ERP's
  side answers workers `503 unavailable` instead of a 401 they would exit on,
  and `FLEET_WORKER_TOKEN_KEY_PREVIOUS` lets the token key rotate without
  restarting (or re-logging) any worker. A host claims only for its own
  `<host_id>-<n>` workers. A lost `next-task` answer hands the same task again
  rather than leasing a second. A handoff reservation lapses after 20 minutes
  and is shown as reserved, not parked. A slug check whose page failed leaves
  the city unverified so it is checked again. A session upload must carry this
  account's `c_user` and `xs`, so it cannot wipe or replace the stored login.
- **Licence outage retries (v1.420.0, RS-529)**: a worker that exits 74 because
  the browser's licence server is out of reach isn't treated as a crash. Since
  v1.424.4 (RS-544) one worker per host probes, after 5 minutes, doubling to at
  most 60, plus up to 25% jitter, with no limit and after any other start, so a
  stock restart never queues behind an outage. The others wait and spend no
  attempts. A probe still up after 15 minutes ends the outage, and the rest restart
  one stagger apart with nobody going to the host. The host's report carries
  `outage_attempts` during an outage. Since v1.425.0 (RS-546) the Fleet tab has a banner
  for an outage, for containers held for a person and for unread fleet alerts, each
  dismissable on its own; since v1.429.0 (RS-553) these are one line each in the
  status panel, an alert's text under **Details**, a held worker with **Show worker**. A worker row names `Licence outage` or `Exit moved`. A
  worker whose port moved after a page opened offers **Restart**, which warns it is
  one boot login, and which nothing does by itself. Since v1.424.3 (RS-543) the outage
  heartbeat keeps the slot's lease for 24 hours, so a worker with no slot takes
  stock accounts first, and a rolling release skips a worker that comes back
  parked on `license_outage` or `exit_moved`, and any running cloak worker during
  an outage, instead of failing.
- **Fleet scheduling and rollout fixes (v1.356.0, RS-407)** — a rollout no
  longer picks a worker the agent will not replace: a held container
  (operator needed, crash limit, stopped by hand), one not running, or a
  worker parked on its account is skipped with the reason in the release's
  `skip_reasons`. A host's report keeps only its own `<host>-<n>` workers and
  the agent's hold, exit code, image id and identity, and a second agent
  instance for one host is refused (`403`, observe-only). Removing a host
  frees the accounts it had reserved for a replacement. **Search now** on a
  switched-off or unverified city is no longer cancelled by the next
  scheduler pass, and two clicks write one task. A city's per-day change moves
  its waiting search at once. Enabling a city needs a matching verdict (a
  mismatch needs Enable anyway), and `reverify` sends a city back for a fresh
  check, which is also how a removed, never-verified city returns; a check
  that keeps ending without a verdict backs off from 15 minutes to 6 hours. Task
  history reads newest first (up to 5000, flagged when cut), so Analysis no
  longer shows the oldest days of its window. The fleet VNC relay is served
  by one backend instance (an advisory lock; the others answer 503, after waiting
  up to 6 s for the lock so a redeploy's handover refuses nobody, v1.433.3) and drops
  a parked worker socket within a minute of its slot moving on (`4409`).
  `fleet-import.mjs` keeps managers' edits unless `--overwrite`, and it,
  `fleet-seed-slots.mjs` and `fleet-fake-worker.mjs` refuse a remote target
  without an explicit opt-in.
- **Fleet claim tickets (v1.360.0, RS-411)** — worker containers never hold
  the host token. The host agent mints a single-use claim ticket for each
  container right before running it (bound to the worker id and any handoff
  epoch, ten minutes, kept only as a hash) and the worker claims its account
  with that. A compromised worker can claim no other account and call no
  host route. A held worker comes back with `docker rm rs-fleet-<id>`; a
  `docker start` claims with a spent ticket, exits 75 and is recreated. The
  host token still claims for one release (older agents and worker images).

- **One fleet, on prod; dev mirrors it (v1.369.0, RS-427)** — the hosts and
  workers belong to prod's ERP. A backend with `FLEET_ROLE=mirror` (dev) holds
  a copy: managers can read every Fleet tab, which carries a banner pointing at
  inventory.recycleservers.com, but every write control is gone and the API
  refuses fleet writes with `409 read_only`. Any agent or worker that still
  calls it gets a 503, never a 401 or 409, so no worker exits (an exit is a
  Facebook login on restart), and the mirror runs neither the scheduler tick
  nor the proxy probe. A worker started with the dev URL keeps working: the dev
  Cloudflare Worker sends any `/api/fleet/*` call that carries a bearer to
  `FLEET_FORWARD_URL` with that ERP's `FLEET_FORWARD_PROXY_SECRET`, while
  managers' cookie calls stay on dev. With `SYNC_KEEP_FLEET=0`, the nightly
  prod→dev copy brings prod's fleet over like any other table. Host token
  hashes are replaced, claim tickets dropped, and sealed proxy URLs cleared.
  Since v1.371.1 (RS-432), a mirror with `FLEET_MIRROR_URL`,
  `FLEET_MIRROR_CLIENT_ID` and `FLEET_MIRROR_CLIENT_SECRET` set answers its
  managers' fleet reads from prod, live. It signs in there as a service client
  holding `fleet:read`, a scope only Settings → Connectors grants and only a
  service client's token may use (since v1.373.1, RS-437, a token a user
  consented to is refused). The banner says the page is live only when prod
  actually hands over a token. Without the variables, the reads come from the
  copy, whose heartbeats age into Offline between syncs. Since v1.373.1 a read
  prod can't answer (unreachable, a 5xx, or a route prod's older release
  lacks) falls back to the copy rather than a 502; a live answer carries
  `X-Fleet-Source: live` and prod's own headers.
- **Add to fleet (v1.364.0, RS-415)** — a manager puts pool accounts into
  ERP-fleet slots from **Monitors ▸ Facebook ▸ Account pool**, no seed script.
  The exits the ERP keeps are added, edited and removed on the **Proxies**
  tab (until v1.376.0, RS-443, on a Proxies card under the pool table); the URL with the vendor login is
  pasted once, sealed, and never shown again (the edit form's field starts
  empty and leaves the saved URL alone). An available account with a
  password and a 2FA key gets **Add to fleet** in its Runs on cell: the
  proxy defaults to a random one with room, or pick one from the dropdown
  (since v1.389.0, RS-471; a full one is disabled, and since v1.390.1 a
  picked proxy a reload removed or filled is not swapped for a random one:
  the dialog says so and waits for another pick; since v1.413.0, RS-514, a
  proxy whose last health checks read down is disabled with "down", the
  random pick prefers one that is up and never takes a down one, and the
  backend refuses a down proxy with `proxy_down`; since v1.414.1, RS-517, both go by the last 24 hours of checks only, and a proxy's new URL starts unchecked; two accounts per proxy by default, the
  `Accounts per proxy` rule on the Settings tab (Cities ▸ Rules before v1.503.0), counted per exit IP since v1.457.0, RS-584: the non-parked accounts on every port that last exited from the proxy's IP, plus the homelab workers there, and a proxy with no known exit counts its own; Unpark is held to the same limit since v1.492.3, RS-654, so a parked account whose seat was taken stays parked with `proxy_full`; there are no home cities to
  pick since v1.374.0, RS-439), and the ERP makes the slot with a desktop browser made
  for the account (Chromium's own user agent, a common screen and scale
  picked from the account number, the proxy's timezone). The account turns
  *fleet* under "ERP fleet" and reads "waiting for a worker" until one claims
  it. Since v1.506.0 (RS-682) a newly added account first rests: no worker
  claims it, and no host starts a worker for it, until the **New account
  rest** on Settings ▸ Workers has passed (in days, 1 to 30, default 1). Its
  Runs on cell reads "resting until …" meanwhile, and the dialog says how long
  the rest is. A change to the setting applies to accounts added after it;
  Unpark and Change proxy start no rest, and Remove then Add starts a new one. **Remove from fleet** takes back an account no worker holds (park it on
  the Fleet tab first) and returns it to Available. Removing a proxy an
  active account uses is refused. Since v1.415.0, RS-521, **Change proxy** on an
  ERP-fleet worker's page moves its account to another listed proxy. Full and
  down proxies are disabled, the pick runs a live check through the proxy, and a
  second screen shows that check, the browser clock change and the risk before
  anything is written; a proxy that failed the check cannot be confirmed, and
  the API refuses a call without `confirm: true`. The slot takes the proxy's
  sealed URL and timezone and keeps the rest of its device. No worker restarts:
  a running one keeps its exit until its next normal start, which signs in from
  the new IP, and its page reads "Still running through …" until then. The
  account's pool log records the move. Homelab workers are not covered. A host now starts only as many workers as
  it has accounts to run, up to its capacity: with capacity 4 and one ready
  account it runs one worker, and each account added brings another.

- **Fleet (ERP-owned)** — since v1.337.0 (RS-394) **Monitors ▸ Facebook** is
  the page of the task queue the ERP itself runs: the backend owns the city
  catalog, the tasks, the hosts and the account slots (`/api/fleet`), and
  identical worker containers on any host pull their next city from it.
  Since v1.367.1 and facebook-tracker 0.14.8, fleet handovers and session
  refreshes preserve the complete saved Playwright state, including local
  storage and IndexedDB alongside cookies. Older cookie-only workers retain
  those saved origins when refreshing their session.
  Since
  v1.344.0 the page has five tabs in the owner's approved design — **Fleet**,
  **Tasks**, **Cities**, **Analysis**, **Account pool** (since v1.368.0 a
  sixth, **Proxies**, before Account pool) — with count chips on
  the tab bar (workers running; tasks running or due now, every kind, in the
  warn colour while any is due; cities; healthy proxies; pool size — since
  v1.373.2) and the title "Facebook fleet" on every one; the earlier Queue, Hosts
  and Slots tabs folded into them, and their paths (`/#/fleet/queue`,
  `/#/fleet/hosts`, `/#/fleet/slots`) redirect. Managers only and desktop
  only; purchasers see Account pool alone, and the phone has no fleet pages.
  Times read in US Eastern, and since v1.390.0 (RS-473) so do the Analysis daily totals and ranges (they used UTC days before); since v1.391.1 (RS-476) the minutes budget counts per Eastern day too. Against a backend without the fleet routes each
  tab says so and the rest of the page is unaffected. Every tab re-reads every
  10 s while it is visible.
  Since v1.351.0 (RS-403) the Fleet and Analysis tabs show the ERP's own rows without waiting for the coordinator, whose rows fill in when they land, read every 30 s and never while the last read is still out; the tabs and the tab-bar counts send each URL once per load and read the pool summary, not the secret-bearing snapshot.
  - **Fleet** (`/#/fleet`, v1.344.0): a status panel, then one table of every
    worker (since v1.361.0, RS-412; before, every account). Since v1.429.0
    (RS-553) the panel opens with a headline ("11 of 15 workers healthy", and how
    many things need a person), the state filter and one row per host: a bay per
    worker slot, solid green for healthy, red with "!" for parked, hatched for
    free, an outline for empty. Clicking a bay shows that worker in the table.
    Since v1.433.0 (RS-557) an arrow beside the headline folds everything under the
    top row, saved per user; it opens unfolded until someone folds it.
    Observe-only hosts sort last and dimmed. A host's row shows how many workers
    are on older builds, running of capacity and, once it is late, when it last
    reported. Its fold gives the agent's version, when it
    last reported, the **Authoritative** switch (off is
    observe-only: the agent reports and starts nothing), the capacity stepper
    (a new worker is a Facebook login; since v1.364.0 the agent runs no more
    workers than the host has accounts for; since v1.382.0 (RS-459) a − that
    would leave a running container numbered above the new capacity asks
    first, naming the containers above it; since v1.385.0 (RS-463) the agent
    never removes a running worker: one above the count keeps running, and once it
    stops it waits until the count reaches it again; since v1.388.0 (RS-470)
    the agent removes a stopped one above the count whose image new workers
    no longer start on, which is not a login; since v1.390.1 with a plain
    `docker rm`, so one a person started meanwhile keeps running) and, while a release rolls, its
    progress line with the worker replaced next (since v1.367.0 only while
    GET /api/fleet/hosts returns a rolling release; without one, workers
    left on an older image get a quiet "1 worker on 0.14.6; new workers
    start on 0.14.7", no bar); **Add host** (the token
    shown once, with the three variables the agent needs) and **Release a
    version** sit in the tab's action row, and a rolling or stopped release
    shows its banner under the strip. Since v1.361.0 (RS-412) the table is
    one row per worker: the ERP's workers, with the slot and account each
    holds, and, until cutover, the coordinator's (host `homelab`); a worker
    both know is the ERP's row. An account no worker holds is not a row: the
    Account pool tab lists it, with its Unpark and Release quarantine. A
    worker that stopped reporting stays as a row for a week after its last
    heartbeat. Each row: worker and VNC port, host, account number and
    masked uid, the state chip with a one-line note (heartbeat age, "keeps
    its task" for a degraded worker, the account's quarantine end), **Now**
    (the city and item being searched with the time on it, "home city" on a
    coordinator worker's;
    "Waiting for a task"; or, for a worker being replaced, "Stopping after
    this task, then back on <version>") with **Park** for a running worker,
    **Today** (minutes of searching against the budget, as a ring), the lease
    epoch and when it renews, the worker's version (muted when it is not the
    host's), and the eye to the worker's page. Running workers come first,
    then silent ones, each by worker id. Since v1.373.0 (RS-436) a worker is
    one of two kinds (three since v1.381.0): **Healthy** (running, degraded or being replaced
    included) or **Parked** (it reports Session expired, Checkpoint,
    Challenge or Dead, which its state chip names, or it went silent; since
    v1.373.1 (RS-437) also when a manager parked its slot). Since v1.381.0
    (RS-458) a third kind, **Removed**: a silent worker that its host's
    latest report no longer lists (the agent removed it, as it does when the
    host's capacity is lowered) reads **Removed by host** in grey instead of
    Parked; since v1.385.0 (RS-463) hosts no longer remove workers and the
    kind is gone. A row whose account another worker now holds shows no minutes.
    Since v1.382.0 (RS-460) every column title sorts the table (descending,
    ascending, then its own order; empty cells last).
    Since v1.505.0 (RS-681) a **Created** column, between Lease and Version,
    shows the day an ERP worker first claimed a slot (its age below, the full
    time on hover; workers older than that release are dated by their first
    recorded stint or state change), and the Lease title explains on hover
    that the epoch counts the slot's claims and each heartbeat renews it.
    Since v1.391.0 (RS-475) hovering or focusing the account opens a brief:
    pool status, when it was imported (date and age) and its batch, its note,
    the worker it is on and since when, its last 7 days of searches (searches,
    cards, opened, alerts, minutes), its last search, and its stints with how
    many ended needing attention or retired. The import and note come from the
    pool summary the tab holds; the rest from GET /api/fleet/accounts/:no/brief
    on the first hover, kept for a minute.
    Since v1.379.0
    (RS-451) a parked ERP-fleet row, and that worker's page, have **Retire &
    free**: the pool account is retired and its slot deleted, the worker is
    refused on its next call and exits, and its host's next container claims
    another free account (a worker parked for an operator stays stopped).
    Since v1.379.1 (RS-452) only when its worker reports Session expired,
    Checkpoint, Challenge or Dead (not Dead for an operator, a proxy fault),
    or a manager parked the slot, or the pool already took the account out:
    a row parked only because its worker went silent has none, and the API
    refuses any other slot with `not_lost`. Since v1.417.0 (RS-523) that
    worker's Watch page has the same button, beside Re-login, under the same
    rule. Since v1.383.0 (RS-461) the toolbar has
    **Release parked (N)** whenever such rows exist: a confirmation lists each
    account, worker and state, counts the parked rows it leaves alone, and
    warns that every account added to the fleet afterwards starts a worker (a
    login); confirming retires them one by one through the same endpoint.
    Since v1.463.0 (RS-592) the table has a **Proxy** column (the proxy an ERP
    worker's account is on, or the homelab port a coordinator worker dials:
    its label, its health chip, and the last check's latency and exit IP or
    error) and the toolbar a **Check proxies** button that runs the Proxies
    tab's full check round and refreshes the table; neither logs anyone in. A
    worker that has stopped and whose account no longer has a slot (retired or
    removed from the fleet) is its own kind, **Free**, grey, waiting for an
    account added on the Account pool tab; Free comes before
    Parked. Since v1.387.2 (RS-469) a worker reads Free as soon as
    its account's slot is gone, for example straight after Release parked,
    without waiting for it to go silent: its next call is refused. Since
    v1.414.4 (RS-520) a Free row holds no account: its Account cell is a dash
    with "was No. n", and its host's container report decides the rest at once,
    not its last heartbeat. It reads Stopping while the container runs, No
    account with no VNC port after that, and is left out once the container is
    gone. A stopped worker of a deleted host reads Parked, not Free: no
    agent is left to start it (v1.387.1). Since v1.501.1 (RS-672) a worker
    whose account another worker has since claimed (a roll moving accounts
    between hosts) also reads Free, running or silent, and its chip's hint
    names the worker the account moved to; before, a silent one read Parked
    with the old account shown as if it were stuck. A Free worker whose container its
    host no longer reports (the agent removed it for being on an old image)
    is left out of the table (v1.388.0); since v1.390.1 so is a Parked one
    above the host's count. Retire on the Account Pool page
    deletes the account's fleet slot too, and with no free account left the
    host runs one worker fewer instead of replacing it. Since v1.380.0
    (RS-454) a worker parked Dead because a Facebook page would not load
    (`connect_failed`) reads **Page didn't load**, with the worker's error on
    hover, rather than Dead, and the row and its watch page offer **Mark
    healthy**: its next heartbeat hands it `resume` once, and it tries again in
    the same browser, with no new browser and no login. The row reads "Mark
    healthy sent" until the worker reports anything but Dead, for at most two
    minutes after it receives the resume (v1.424.1, RS-541); after that the
    button works again. A worker build
    before facebook-tracker 0.15.0 cannot take it, and the button says so.
    The worker itself now tries a page that times out twice more, 10 s then
    30 s apart, before it parks. Since v1.411.0 (RS-512) the ERP does not
    wait for a manager: a park like that on a 0.15.0+ worker that still
    heartbeats is sent `resume` by itself 10 min in, then 30 min after that
    try, then hourly, 8 tries per run (recorded as `requested_by` `auto`).
    The count starts again after an hour of Healthy. Since v1.424.1 (RS-541)
    no try is sent or spent while the proxy's latest check, under 15 minutes
    old, is failing, and the Auto-retry row says so; once tries are spent, a
    proxy that failed a check after the last try and now passes starts them
    over. A network blip on
    2026-11-01 had parked three workers for 37 h. The worker page reads
    "Parked: couldn't reach Facebook · since …" instead of a bare Dead, adds
    an **Auto-retry** row (the next try, or that the tries are spent) and
    offers Mark healthy. The
    toolbar has the legend with counts (All workers, Healthy, Free, Parked), a
    host select and a search over worker, account, city and host; since v1.371.0 (RS-431) the
    tab opens on Healthy rather than All workers. The foot says "N of M
    workers · R running on K hosts". Since v1.502.0 (RS-674) there is no Free
    kind: a worker whose account left the fleet, or was claimed by another
    worker, is no row, no box on its host's rack and is left out of All
    workers and of "N of M workers healthy". The legend is All workers,
    Healthy, Parked. Such a worker only waits for an account, and its
    striped box read as a worker that had failed to start. Since v1.367.0 (RS-418) a coordinator
    worker the fleet retired (`retired_at` on its health row) is left out
    of the rows, the counts, the host select, the tab bar's running count
    and the activity aside (since v1.373.0 there is no Retired chip); a
    retired worker's own page still opens, dated, without Re-login.
    The coordinator's activity aside stays under the table while its rows
    exist; since v1.350.1 it spans the full width and its list stops at 480px
    and scrolls. There is no Pause on a roll: the backend has no route for it.
    Since v1.409.0 (RS-507) each ERP account can run CloakBrowser, a stealth
    Chromium, instead of stock Chromium. The slot's device carries
    `browser_engine`, a `cloak_seed` and a `cloak_gpu` derived from the
    account number, and the claim hands them to the worker, which uses them
    from its next normal start. The table has an **Engine** column (Stock,
    or a CloakBrowser chip with its seed and GPU). A row offers **Switch to
    CloakBrowser** only while its account has no live session: its own last
    state (its worker's report for this lease, else its latest state event)
    is Session expired, Checkpoint or a challenge, or no worker has ever held
    it and it has no saved session. Parking alone is not enough, since the
    saved session goes out again with the next claim. It also has to be never
    switched before, with CloakBrowser on and a seat free. The confirmation
    names the fingerprint and says the move is one way and that Facebook
    sees a new device on the account's next normal start. It also says not to
    re-login the account before then: Re-login and Mark healthy answer 409
    `engine_mismatch` while the worker runs a different engine from its
    slot's. A worker parked on a lost session holds its lease and never reaches
    that start by itself; the refusal says Park then Unpark frees the account,
    which can take more than one login because the worker may claim another account first (v1.433.2). A worker older than 0.18.0 (v1.443.0; 0.17.0 from v1.424.2) is never handed a CloakBrowser slot,
    which waits for one that can run it. Since v1.421.0 (RS-537) the profile
    (engine, seed, GPU, timezone) is kept on the pool account, so removing and
    re-adding an account brings the same machine back and it still can't be
    seeded twice, and no two accounts can hold one seed. Since v1.430.0 (RS-554), and with worker 0.18.0, each cloak browser reports what it
    really showed before any Facebook page: the first report is the account's
    record, shown beside its seed with the date and build. A first launch that
    looks like another account gets a new seed; one already shown to Facebook
    keeps its seed and managers get an alert; a browser that differs from its own
    record parks **Fingerprint changed** until a manager clicks **Accept change**.
    The first device stays with the account, so a re-add can't change its screen.
    This proves accounts differ by our own hash, not that Facebook sees separate
    machines. A proxy timezone edit,
    or Change proxy, leaves that timezone alone and only moves accounts with no
    profile. **Add to fleet** has a Browser choice (v1.431.0, RS-555): CloakBrowser,
    the default, which starts a new account on a seat of its own, or Stock Chromium.
    Since v1.457.0 (RS-584) the dialog has no Pilot field, and either browser can
    share an exit IP up to the `Accounts per proxy` limit. The API can still name a pilot and an arm, which enrolls
    the account in one step: `POST /api/fleet/slots` writes the enrollment
    (`fleet_pilot_enrollments`, which outlives the slot and the account), the
    profile, the proxy and the slot in one transaction, so no worker can claim a
    half-set slot. An enrolled account with no pinned clock takes its timezone
    from the measured exit, not the proxy's typed one, and enrollment is refused
    if the fresh measurement names none (v1.422.0, RS-538). Enrollment refuses a proxy whose latest measurement failed or is over 15
    minutes old. Until v1.457.0 it also refused an exit IP that another slot, an
    active enrollment or a homelab worker used, and a normal add or Change proxy
    was refused on a pilot account's exit IP; the per-IP limit replaced both. With CloakBrowser off, existing cloak accounts keep claiming
    and keep their licence; only new ones stop. A CloakBrowser claim also says
    which exit IP to expect (`expected_exit_ip`, `webrtc_ip`): the last one
    seen, however old, since v1.424.3 (RS-543). A cloak slot, or a pilot account
    not yet logged in, whose listed proxy has no reading at all, as after a URL
    edit, waits for the next round and isn't counted when the host sizes its
    workers. A pilot's first login is held until its first Facebook page, not its
    first claim, and also when the exit's zone moves (another slot on the same exit
    holds nothing since v1.457.0); a re-add or Change proxy re-records the exit and its clock. A seed
    another account holds is drawn again. A pool account with a profile or a pilot
    record refuses a new UID. A remove and re-add can correct a pilot or arm before the first
    claim (v1.425.0). A refusal from
    `POST /api/fleet/slots/:no/engine` reads as a sentence: a live session,
    CloakBrowser off, every seat taken, or switched before. A CloakBrowser
    row offers **Back to stock**, another new device, only while no worker
    can be starting on it (parked, no worker, or a lost session). It is
    refused once the cloak session has been healthy. A
    **Browser engine** row in the status panel keeps its loss rates visible and
    folds away the **CloakBrowser on**
    switch (`cloak_enabled`, default off; off stops new switches and leaves
    switched accounts alone), the seats stepper (`cloak_max_slots`, default
    1, the license's session limit; parked cloak slots count) and the
    losses per 100 account-days over 30 days for stock, CloakBrowser and the
    stint baseline. Since v1.503.0 (RS-677) the row only reports: it shows
    whether CloakBrowser is on, with a link to the Settings tab, where both
    settings are now changed. The ERP worker page shows the engine, seed and GPU under
    the browser. Since v1.412.0 (RS-513) the license travels as its own Worker
    secret, `CLOAKBROWSER_LICENSE_KEY`, added to a claim's env only for a
    CloakBrowser device. A worker new enough for CloakBrowser takes a free
    CloakBrowser slot before a free stock one. A release can be **staged**
    (`POST /api/fleet/releases` with `staged: true`): new containers start
    on its image and no running worker is replaced, so one canary worker can
    try a new image without logging every account in again. The Hosts tab
    shows "Staged: new workers only" until an ordinary release supersedes it.
    Since v1.412.1 an account no fleet worker has held (`fleet_held` false)
    switches even with the seller's cookie, which carries no fleet fingerprint.
  - **Tasks** (`/#/fleet/tasks`, v1.344.0): the belt, then the task table
    with the city log beside it. **The belt** is one row per enabled item on
    a 24-hour window centred on now, in quarter-hour buckets: searches done in
    the last 12 hours as green squares to the left, the overdue stack at now
    as one amber bar labelled "N due now", running tasks as blue marks just
    right of now (one per worker), and waiting tasks at their due time as
    outlined squares, amber-outlined inside the next hour; a bucket past seven
    tasks shows "+N", hover names each task's city, time and worker, and the
    axis ticks every third Eastern hour. Each row's label gives the item,
    "done of total searched since <time>" and "running, due now, due by
    <time>"; the sentence above says how many workers are searching and how
    many wait for work, how many city-items are due and how many minutes the
    backlog takes at the measured task length (the mean of today's finished
    searches, six minutes before any finish), done in the last 12 hours and
    due in the next 12. Only searches count; a slug check or a probe is not a
    city-item. **The table** lists the range (last 24 h, last 7 days, today
    Eastern, v1.473.1) plus everything waiting, narrowed by a state segment (All, Running,
    Due, Done, Cancelled, Expired, each with its count under the other
    filters since v1.373.2), an item select and one search box over
    city, worker and account; a row gives the city, item, state (Running,
    Due, Later, Done, Cancelled, Expired, plus "front of queue" on a manual
    task), the due time with what happened to it, the worker and account,
    how long it took (ticking while it runs), cards, alerts and why it
    exists. Running rows come first, then due, then finished, then waiting
    for later; the foot counts the rows and the last 24 hours' finished
    searches. It shows 60 rows and, since v1.377.4, adds the next 60 each
    time its end scrolls into view; a new filter or range starts again at the
    top. Clicking a row opens **the city log** in the aside: the city's
    name, slug, region and searches a day (no home worker since v1.374.0,
    RS-439), then per item the open task and the last two finished ones, each
    with its events timed in Eastern, refreshed every 10 s; **Search now** and
    **Edit** (the Cities tab) sit on it. **Search a city now** is a dialog in
    the action row (a city, one item or both, with when it was last searched
    and when it is next due); **Start the round now** previews and confirms
    as before.
  - **Cities** (`/#/fleet/cities`, v1.344.0): the catalog, with a lede that
    counts the cities, the searched, the verifying and the off.
    The toolbar has the legend (All, Enabled, Verifying, Disabled; Pinned
    went in v1.372.0, since nothing read it), a
    region select and a search over name and slug. Verifying cities come
    first, each with an inline row under it: "Added <when>. A worker will
    open the slug between tasks and confirm Facebook shows <name>" with
    **Skip the check**, or, when the label Facebook returned does not match
    the name, "Facebook showed <label>, not <name>. The slug may be wrong"
    with **Enable anyway** and **Remove**. A row gives the city with its slug
    (linked to Marketplace) and a non-default radius, region, the status
    chip, searches a day (Default or a fixed count), per item a cell with the
    last search (time, cards, alerts) and the open task as a chip — the
    worker searching it, "due, waiting N min", or "next <time>" — and the
    row actions (the Home of column went in v1.374.0, RS-439): **Search
    now**, **Remove**. A disabled city offers **Enable**, a removed one
    **Restore**; a city removed before its slug was verified asks whether to
    **Enable anyway** instead. **Rules**, beside **Add city**, edits the
    fleet-wide settings (searches per city per item, budget per account,
    lease, longest task, familiar window, round-start skip, quarantine and
    its probe interval, and since v1.358.0 how many days of task history to
    keep, 30 to 730, default 90); a change reaches each worker at its next
    task. Since v1.435.0 (RS-562) it also sets **Paced accounts**, the share of
    accounts that spread their budget across the Eastern day instead of
    spending it after midnight, and for each item how many times a city's gap
    it waits (2 searches it half as often). An account mostly blank on an item
    where others find cards is quarantined, and such a blank no longer costs
    the city its turn: the next account retries once. Finished, cancelled and expired tasks older than that are deleted
    hourly with their logs, except each city and item's last search and each
    city's latest slug check. Since v1.503.0 (RS-677) the fleet-wide settings
    are on the **Settings** tab, and the button is **Cadence**: it sets only
    how often each item is searched, and links to Settings.
  - **Analysis** (`/#/fleet/analysis`, v1.344.0): the search-to-alert
    pipeline that used to sit on the Fleet tab, with a range segment (Today,
    7 days, 14 days) that sums the ERP fleet's finished searches per Eastern day
    (`GET /api/fleet/stats/funnel`, since v1.377.1, RS-446; before, the
    coordinator's counters, which the ERP fleet's workers do not report to,
    so every stage read 0): searches, result cards, the title gate, listings
    opened, the keyword gate, new to us, model reviews, **Passed the model**
    and alerts. Since v1.378.0 (RS-450, facebook-tracker 0.14.18) a task's
    result counts the three gates and what passed the model: a fresh verdict
    that clears the score and minimum-units gates. Passed the model replaced
    the Coordinator stage, which the ERP fleet never counted; its card also
    shows how many of those a worker held back because fleet alerts are off,
    and the claim and de-duplication text moved to Telegram alert. A stage
    no day in the range reported shows "—"; one only some days reported
    gives no pass rate against a stage counted on every day. Since v1.380.2
    (RS-457) a day sums those stages over the searches that reported them,
    and one where only some did (an older worker searched) makes them partial:
    a stage summed over fewer searches is starred with a footnote naming how
    many of the range's searches counted it,
    the alert's rate leaves out what was held back, and a step over 100 %
    shows no number. Between
    stages the pass rate from the last counted stage (cards per search as
    "×N", every other step as a percentage, amber under 50 %) and under the pipeline the
    headline ratios: what passed the model and what was held back, cards per
    alert, reviews per alert, the title gate's drop before a page is opened
    and the model's drop of what it reads, read against what passed it and
    left out when that is not wholly counted (v1.380.2). Then
    two per-day bar charts for the last 14 days from the same counts, each
    on its own axis — reviewed by the model, alerts — in one hue with today's bar grey as
    partial, three gridlines, labels on the first, highest and today's bar, a
    hover title per bar, the 14-day total and the full-day average. Then
    **Where the alerts came from**: per city over 14 days, the alerts, the
    model reviews from the fleet's finished tasks on it (the task list is
    capped at 1000 rows), the alert rate when the finished tasks account for
    the same alert total and the task list is not capped, the last alert's
    day (the Searched by column went in v1.374.0, RS-439). The coordinator's
    counts are not tagged per worker, so there is no worker or item filter.
    Since v1.408.0 (RS-506) the backend also keeps every change of an ERP
    worker's state, stamped with its slot's browser engine, and
    `GET /api/fleet/stats/engine-loss?days=30` (manager-only, 1 to 365 days)
    answers per engine the account-days on a worker, the entries into
    SESSION_EXPIRED, CHECKPOINT and CHALLENGE_* (a re-entry without a
    healthy state between is the same loss) and losses per 100
    account-days, with a `retro` block from the stint ledger's `problem`
    and `retired` endings as the stock baseline from before the history.
    Since v1.409.0 the Fleet tab's Browser engine card shows it.
    Since v1.423.0 (RS-539) the tab also has a **Cohort report** for the
    CloakBrowser pilot, from `GET /api/fleet/stats/cohorts` (manager-only). With
    `pilot` it answers that pilot per batch and arm, one row per arm across
    batches, and its accounts. With no pilot it is a supplier scorecard: accounts
    first claimed in the last `days` (default 30), by batch and engine. Lost means a
    stint ended retired or problem within 24 h or 7 d of first claim, and the record
    survives the slot and the pool row. The headline is failed, shown first: lost, plus
    never reached HEALTHY, plus sitting in a lost state nobody has retired yet, with
    stint lost beside it as the supplier-comparable figure. Failed starts stay in their arm, never-claimed
    accounts are apart, an account released or parked by a manager first is unknown,
    and a running clock is neither. Accounts touched by an exit change or licence
    outage are flagged, with results with and without them. It also shows completed
    searches per account in the fixed 7 days, recovery boots (an upper bound on logins)
    and CloakBrowser slots against the setting and the pilot cap of 18, parked ones
    counted. It shows counts beside percentages and never a verdict.
  - **Proxies** (`/#/fleet/proxies`, v1.368.0, RS-424): the health of every
    proxy port the fleet browses through, between Analysis and Account pool,
    with the number down as a warn-coloured chip on the tab bar. Rows are the
    ERP's proxies (by label) and every port the homelab
    console holds, dialed or idle (by host:port, marked Homelab; v1.368.1,
    RS-425). A port on both lists is one row, the ERP's. Every five
    minutes one backend instance checks each ERP proxy through the proxy
    itself, http, https or socks5, with a lookup at ipinfo.io, and calls
    rs_console's `/v1/proxies/health` to do the same for the homelab ports
    (facebook-tracker 0.14.14); a console without it leaves those rows
    out with a note, and one that stops answering keeps them as last
    reported. A row gives the state — **Up**, **Degraded** (slower than 3 s,
    or one missed check after answering), **Down** (two misses in a row) or
    **Unchecked** — with the error under it and the Exhausted chip or "n of 5 failed" (RS-556, which also adds an Exhausted filter), the
    last latency, the exit IP with its city, region and country (ISP on
    hover) and "was <ip>" when it changed in the last 24 hours, the day as 48
    half-hour ticks in each bucket's worst state with the uptime over its
    checks, when it was last checked, and who uses it (the ERP accounts on it
    with "parked" and the homelab workers, linked, or "Nobody"). An account
    counts on a row, and against its proxy's limit, through its slot's proxy;
    the slots seeded at cutover named none, so `fleet-link-proxies.mjs` lists
    their exits and links them (v1.376.1, RS-444). Down rows come first. The
    toolbar has the legend with counts, a source select and a search over
    label, port, exit IP, city, worker and account. **Check all now** runs a
    round unless one started in the last 15 s; the row button checks one ERP
    proxy (homelab ports are checked together). Checks are kept 14 days. No
    proxy login reaches the browser, the log or the table.
    Since v1.419.0 (RS-527) Used by shows a yellow dot at 5 to 10 accounts and a
    red dot above 10, with the count and reason on hover. Since v1.419.1 (RS-528)
    the count is per exit IP: non-parked ERP accounts plus homelab workers over
    every port last seen on that IP, with the dot on each of those rows. A port
    with no known exit shows none. The thresholds are fixed and don't follow the
    per-proxy limit.
    Since v1.422.0 (RS-538) each check keeps the exit's zone, and every change
    of a port's exit IP or geo is recorded for good with the accounts and
    workers on it then; a failed check is not a change. A change under an
    account or worker notifies the managers: one notification per remap, at
    most one every 30 minutes. The Exit column flags **Zone differs** (a device
    keeps another zone than the exit), **Measurement stale** (no check in 15
    minutes) or **Never measured**, **Exit unknown** (the last check found no
    exit) and **Exit changed** (in the last 24 hours), with the detail on hover.
    These only report: no device or timezone is changed. Homelab ports have no
    zone, since rs_console doesn't send one. **First login held** marks a pilot
    account that has never been claimed and whose port has moved off the exit it
    enrolled on. No worker starts it, so no login happens, until a manager
    re-adds it or uses Change proxy, which records the fresh exit. Claimed
    accounts and accounts outside a pilot are never held.
    Since v1.376.0 (RS-443) the tab is also where the ERP's proxies are
    managed: **Add proxy** beside Check all, and Edit and Remove on each ERP
    row, the same forms the Account pool card had (homelab ports stay
    read-only; a mirror shows neither). An ERP row's Used by leads with how
    many accounts of the per-proxy limit use it, warn-coloured when full.
    - **The per-IP account limit** (v1.503.0, RS-677). Facebook grows
      suspicious of an IP that many different accounts sign in from. Once
      `max_accounts_per_ip` accounts (Settings, default 3, 0 for off) have
      used an IP, these refuse a new account with `ip_used_up`: Add to fleet,
      Change proxy, Unpark and Assign. No worker can claim a slot whose
      account the IP doesn't already count, and the host doesn't size a
      worker for it. Accounts it counts already keep running and can claim
      again; nothing is stopped. The non-parked slots waiting to sign in
      there count too, so adding several at once can't pass the limit.
    - **How it is recorded.** Per IP, not per port, so two ports on one IP
      share a count. Each claim and Assign records the account. Each proxy
      health round, every 5 minutes, records every running account on the IP
      its port exits from, and keeps the one it left when the port rotated.
    - **On the row** (v1.503.1, RS-678; v1.503.0 had a separate IPs tab,
      whose old link now opens Proxies). Under the exit IP, "IP used by n of
      N", warn-coloured one short of the limit, unfolds into the accounts
      behind the IP:
      - the slots waiting to sign in first, then each account with its uid,
        first and last seen and the port it came through, marked **On it
        now** or **Before reset**;
      - when the count was last restarted and by whom;
      - **Mark reusable** (with a confirm, not on a mirror), which restarts
        the count from now. Accounts on the IP right now keep counting
        (v1.512.2, RS-697), so waiting slots can't sign in past the limit before
        the next round. Two claims or two Assigns can no longer both take
        the last place on an IP, and Unpark refuses a slot whose proxy is no
        longer on the list until its proxy is changed. A port that moves to another IP is usable again without
        anyone acting, and moving back brings the count back.
    - **Rotate IP.** One red label beside the health says the port's IP must
      be rotated in Decodo before it takes a new account. It shows when the
      IP is exhausted (more than 5 accounts failed on it) or used up, and its
      hover says which. Those rows sort first, the lede counts them, and the
      tab bar's Proxies chip turns to their number while there are any. Add
      to fleet and Change proxy list such a port disabled.
    - **Legend** (v1.503.1, RS-678): **All**, **Working** (up, or slow,
      which the row marks **Slow** with the reason) and **Down**, each
      explaining itself on hover. A port not checked yet shows only under
      All. Exhausted, IP used up, Degraded and Unchecked were filters in
      v1.503.0.
  - **Settings** (`/#/fleet/settings`, v1.503.0, RS-677): every fleet-wide
    setting in one place, in four cards:
    - **Proxies and IPs:** accounts per IP, ever, explained under its field,
      and accounts per proxy.
    - **Searching:** searches per city per item, budget, paced accounts,
      familiar window, round-start skip, quarantine and its probe.
    - **Workers and history:** lease, longest task and task history.
    - **Browser engine:** the CloakBrowser switch and seats.
    Values are kept as typed and checked against their bounds. A bar at the
    foot says whether anything is unsaved, with Discard and Save, and Save
    sends only what changed. They used to be on the Cities tab's Rules dialog
    and the Fleet tab's engine row.
  - **Account pool** (`/#/fleet/pool`, v1.344.0): as before, plus a **Runs
    on** column: the ERP worker holding the account's slot with its state
    and epoch, linking to the worker page; else the coordinator's worker as
    the Holder column shows it; else why nothing runs it (quarantined,
    parked, the purchaser who took it, or the pool status). Since v1.361.0
    (RS-412) a quarantined account's cell has **Release** and a parked one's
    **Unpark** (with its confirm), which used to be on the Fleet tab.
    Since v1.364.0 (RS-415) the cell also puts accounts into the ERP fleet
    and takes them out (below). The Proxies card that sat under the table
    moved to the Proxies tab in v1.376.0 (RS-443).
  - **The worker page** (`/#/fleet/worker/<id>`, v1.337.0) recognises a
    fleet worker: state, last heartbeat, account and epoch, version, the task
    it holds (city, item, since when, lease), and **Watch**, its browser
    through the ERP's own relay, view-only (since v1.366.0, RS-417, **Watch browser** opens the
    watch page below instead). Any other id shows the
    coordinator's worker page as before. Its back link leads to the Fleet
    tab (v1.344.0).
    Since v1.365.0 (RS-416) a fleet worker gets the homelab worker page
    itself, on the same layout (`fleet/workerDetail.tsx`) and from one read
    (`GET /api/fleet/workers/:id`, manager-only, no secret value or proxy
    URL): the login as title, Live / Stale / Needs attention / Offline, the
    stat row (alerts and stopped tasks over 7 days, last finished search,
    open checkpoints), rows for the pool account, its stored secret kinds,
    the session expiry the worker reports, the slot's device, the pool
    cookie's age as Session backup, the listed proxy (label, host:port,
    timezone), the slot (epoch and lease, parked, reserved, quarantine), the
    cities it searched lately, latest first (since v1.371.3, RS-434, with a
    note that they are what the queue handed it in the last 7 days, not a list
    tied to it; no home cities since v1.374.0, RS-439), today's budget
    minutes, host and build (amber when behind the latest release). Last listing and Session file
    read "—": the fleet has no source for them. A worker parked on a wall
    or lost session shows it under **Open checkpoints**. Actions: Watch
    browser, Park / Unpark, Remove from fleet (once no worker holds the
    slot), Search a city now, Release quarantine. Accounts used, the City
    log (its 24-hour tasks) and History (task events and pool stints) follow.
- **Facebook account pool** — a second tab at **Monitors ▸ Facebook**,
  linked directly at `/#/fleet/pool` (v1.261.0). Managers see a status legend
  with counts that filters (since v1.502.0, RS-674, led by a **Healthy** chip: the
  fleet accounts whose worker is healthy now, the same count as the Fleet
  tab's Healthy; with the fleet unread it is hidden. Since v1.502.2, RS-676,
  the tab opens on **Available** instead of Healthy) (the key-tag rail left the manager's view in
  v1.263.0; purchasers still pick from it), a searchable account table, supplier-row
  import with duplicate/credential checks, an editor, retirement/removal,
  cookie freshness and UID checks, and recent activity. Purchasers see the pool
  instead of the Fleet controls: take up to two accounts, reveal/copy their
  credentials and live six-digit 2FA codes, return them or report a login problem.
  Since v1.262.0 the pool is stored by the backend (`/api/facebook-pool`):
  every change is shared and survives a reload, the two-account limit and the
  "holder or manager" rule on return/report are enforced in the transaction,
  an import lands whole or not at all (naming the rows whose UID collided),
  and the `#` is never reused. Logins (password, 2FA key, e-mail password,
  cookie, access token) are sealed at rest under `FB_POOL_KEY`; the nightly
  prod→dev copy blanks them, the access token too since v1.316.1. A
  purchaser's read carries the login of the accounts they hold and only the
  rack — status, holder, age, the cookie's `c_user` — for the
  rest; the activity ledger (every add, import, edit, take, return, report,
  retire, remove, plus copies and reveals of a login) is manager-only. In
  production without `FB_POOL_KEY` the pool routes answer 503 and name the
  variable. The pool is the human side of the picture; the fleet's own vault
  of worker logins (RS-254) stays a separate, write-only store, and `fleet`
  here says which worker an account went to. Since v1.269.0 that worker is
  picked from the fleet in the editor (picking one is what makes an account
  Fleet; None returns it to Available), the table links the holder to the
  worker's page and shows the worker's Live / Stale / Attention / Offline
  status in place of Fleet. Since v1.279.0 a click on any value in the
  table — UID, password, 2FA code, e-mail, e-mail password, recovery, cookie,
  notes — copies it (secrets are logged), masked passwords reveal from the eye
  beside them, and the editor opens from the pencil at the row's end. A cookie may be
  pasted as a header line or as the JSON a cookie extension exports, and a
  2FA key as the base32 key or an `otpauth://` link, on the Pool tab as on
  the Fleet tab (v1.262.1). Since v1.377.0 the Cookie cell says how long
  ago the session was saved ("Saved 12 min. ago"), with the exact time and
  who saved it (the fleet worker that uploaded it, or the manager who pasted
  it) on hover. The editor adds what the stored session holds: cookies and
  the site storages a worker's upload carries. Since v1.495.1 the page is
  sent a stored session as its cookies and those counts, never the site
  storage a worker saved, so the pool loads and saves whatever size the
  sessions reach. An edit leaves the saved session untouched unless a new
  cookie is pasted, and the access token unless it changed. Pasting over a
  session a worker saved shows a warning first, and a replace from a page
  older than the session's last save is refused (`fpCookieStale`) with
  nothing saved (RS-656). The import maps a pasted
  header row by column name. Since v1.310.1 a second Password column after the e-mail is the
  mailbox's, and any other repeated column refuses the rows that fill it.
  Every row splits on the header's delimiter. Without a header, columns are
  read by position, and a note in the older place right after the cookie
  still arrives as a note. Since v1.272.0 the pick does more than label the
  account. Saving a newly picked worker, or **Send the login again**, writes
  the account's login, password, 2FA key and e-mail into that worker's vault
  account with password login allowed, and queues Re-login. The worker then
  signs in inside its own browser, through its own proxy; any checkpoint is
  finished in Watch. Since v1.290.0 the account's own cookie is seeded as the
  worker's session (RS-308) and, since v1.308.0, its access token travels too
  (RS-338) — for a first-party token the worker can mint a fresh session from it
  when the cookie lapses; the purchased-pool tokens are not first-party, so they
  fall back to the cookie path (see the Fleet-accounts note above). Either way
  the secrets stay server-side and nothing secret reaches the browser. The
  ledger records it as `assigned`. A worker that already holds
  another account, or an account with no password, is refused (RS-275).
  Since v1.280.0 the backend checks every Available, Taken and Fleet account on
  Facebook once a week, through the public profile-picture lookup (anonymous,
  no login, so it says nothing about the account's sessions). An account
  Facebook reports as disabled or gone moves to **Needs attention**, keeps its
  holder, and logs "Weekly check reported #n · disabled". A lookup that fails
  changes nothing and is retried within the hour. This is not a cron job: an
  hourly backend loop picks the accounts whose last check is over 7 days old,
  so deploys don't reset the week. The account's detail panel shows when it was
  last checked. A checkpointed account still looks alive to this lookup
  (RS-284). Since v1.306.0 the manager's table shows about ten rows and scrolls
  for the rest with the header pinned, and every column header sorts the rows —
  a first click ascending, a second descending — so the pool can be read by
  UID, status, holder, cookie freshness or any other field (RS-336). Since
  v1.375.1 the table card runs as tall as the Recent activity and Pool rules
  column beside it, showing more rows when that column is taller (RS-442).
- **Watching a worker's browser** — `/fleet/watch/<worker>` shows the live
  Chromium a Facebook worker is driving, through noVNC, view-only until
  "Take control" is ticked (and handed back when the tab is hidden), with
  Re-login and Reconnect.  The socket is same-origin
  (`/api/coordinator/vnc/<worker>/ws`); the backend admits it through the
  usual middleware plus an Origin check, mints the facade's single-use VNC
  ticket and relays bytes, so the facade token and Cloudflare Access
  credentials stay server-side.  Offered for every worker the facade can
  bridge to (`RS_VNC_TARGETS`) (v1.204.0).  The relay re-checks the
  manager's session every minute.  A manager who is signed out, deactivated
  or demoted loses the view within a minute.  When the access token behind
  the socket runs out, the viewer reconnects on its own with a fresh one and
  keeps control if it had it (v1.209.1).  It is opened from the worker's page,
  and its back link returns there (v1.263.0).  A **Sign-in** panel beside the
  browser shows the worker's Account pool login (login, password and email
  password behind a reveal, account UID, recovery email, Facebook profile),
  its live 2FA code with a countdown, and the worker's state, region,
  session, heartbeat, proxy and build.  The code band lights up while the
  worker is in a 2FA challenge.  A click on the code copies it.  While
  "Take control" is on, **Type into browser** sends the code, login or
  password as keystrokes into the focused field of the remote browser,
  because a copied value doesn't reach the VNC session.  Copies, reveals and
  typed secrets go to the pool's activity ledger.  A worker whose login
  isn't in the pool gets the vault summary and a link to the pool instead.
  The panel can be hidden, which is saved per user, and it stacks under the
  browser below 1100px (v1.276.0).  Since v1.277.0 a re-login can be
  followed as it runs (RS-280). From the worker's page, **Re-login & watch**
  queues it and opens this view (**Re-login only** keeps the old behaviour).
  A strip above the viewer then says where the login is: queued, signing in,
  needs you (a captcha, a code or a login form left open, with a Take control
  button), signed in, or did not finish. While a login is in flight the page
  re-reads the fleet every 3 seconds instead of every 30. The worker collects
  the request within about 10 seconds between sweeps (facebook-tracker
  v0.9.0); mid-sweep it starts at its next search. A coordinator older than
  v0.9.0 reports no steps, and the strip stays hidden.  **Full screen**
  (v1.282.0, RS-296) gives the browser and the sign-in panel the whole
  display, with the browser scaled to fill it, the panel beside it at any
  screen width (v1.291.1). Taking control enters full
  screen and handing control back leaves it. Esc only shrinks the view, and
  control stays on. A bar at the top repeats the status, Take control,
  Re-login, the panel toggle and Exit. Since facebook-tracker 0.12.4 (RS-295)
  the view is cropped to the worker's browser window, not its whole X display.
  Since v1.366.0 (RS-417) an ERP-fleet worker (`worker-60-14-1`) gets the
  same page at the same path, opened from its worker page's **Watch
  browser**: the live browser through the ERP's own relay
  (`/api/fleet/vnc/<worker>/ws`), Take control, Full screen, Hide account and
  the Sign-in panel with its slot's pool account (Pool #N, live 2FA code with
  Copy and Type into browser, login, password, UID, Facebook user), then
  state, host (the fleet has no region), session, heartbeat, the listed proxy
  (label, host:port, timezone; no exit lookup) and build. Its **Re-login**
  shows the same confirm and queues a one-shot `relogin` directive the
  worker's next heartbeat (within about 20 seconds) delivers once
  (facebook-tracker 0.14.4 or later); the strip says queued, taken, or needs
  you when the worker reports a checkpoint or challenge after it. Re-login is
  greyed out for a worker that holds no slot. Homelab ids keep the
  coordinator's feed.

- **Leads ▸ Website** (`#/leads/website`) — the manager inbox for the public
  website forms (v1.187.0; called Web submissions and top-level in the sidebar
  until v1.436.0, whose old links still open). The ram4cash.com sell form (`POST /api/public/intake`) and the
  recycleservers.com quote form (`POST /api/public/quote`) each store a
  `WS-nnnn` row and notify managers, in the app and, since v1.462.0, with a
  lead alert on Telegram (form, reference, contact, lines or hardware, notes),
  posted by the Facebook chat hub's account to the lead-alert chat set on
  Leads ▸ Facebook ▸ Settings ▸ Telegram (v1.464.0), or else to the hub group's General topic; nothing anonymous touches orders. The page
  lists them by status (new / contacted / converted / archived / spam) with
  counts, a site filter and search; a submission opens with its details, line
  photos, a status + staff-note triage panel and its email conversation. **Create
  Draft PO** converts a sell lot once into a Draft PO owned by the clicking
  manager (lines at cost 0, photos copied, seller filed as a house-account
  supplier with source `web`; a pickup per the seller's choice, paid by PayPal —
  a pickup converted as cash until v1.403.0).
  Both endpoints allow 5 submissions a minute per IP. Each form carries a
  hidden trap field (`rs_hp`; `website` from older site bundles) that bots fill
  and a browser's autofill sometimes does. A submission with it filled was
  dropped silently until v1.491.1; now it is stored as **Spam** with what the
  field held, shown on its triage panel, and answered with its reference like
  any other. It keeps no photos, raises no notification or Telegram alert, and
  stays out of the daily ceiling; at most 50 are kept per UTC day, and from
  v1.511.3 (RS-703) at most 3 from any one sender address (an IPv6 /64 counts as
  one), and one that
  fails validation or comes past that cap is still dropped. The sidebar item carries a badge with the number still `new`
  (v1.405.0). It polls each minute while the tab is visible, re-reads when the
  tab returns, and follows a triage, conversion or reply at once.
- **Public buyer catalog** (v1.499.0, RS-668). A manager shares one link and
  anyone who opens it can browse what we have and send an offer, with no
  account and no questions asked of the manager first.
  - **Sharing.** Desktop Inventory ▸ **Share catalog** copies
    `https://<erp>/shop/<token>`, creating the link on first use. The caret
    beside it opens the catalog, turns the link off or on, or replaces it with
    a **New link** (with a confirm). A switched-off or replaced link shows
    "This link is no longer active". The link is the workspace setting
    `public_catalog`, managed only by `/api/catalog-link` (manager-only).
  - **What a buyer sees** (`GET /api/public/catalog/:token`). Only stock that
    is in hand and free: lines in Reviewing or Done on a PO that isn't
    archived, less what a committed sell order (Shipped, Awaiting payment) or
    an active eBay listing holds. Draft and Packing orders reserve nothing, as
    everywhere else in the ERP (1.499.1).
    Products fold the way the grouped Inventory view folds them. Each card
    shows category, specs, part number, conditions, a photo and the free
    quantity, in a dense list sorted by stock or part number. The page follows
    the device's language.
  - **Photos** (1.500.0). Each product carries up to six photos from its lots:
    the label scan first, then the goods photos added to the PO lines. The list
    shows the first as a thumbnail, with "+n" when there are more. From
    1.501.2 the catalog serves them itself, at
    `/api/public/catalog/:token/photos/<tag>`, and only while their line is
    listed: the stored URL named the PO, the line and the uploaded file. A
    thumbnail asks for `?w=320` or `?w=800`, resized to WebP. From v1.511.7
    (RS-699) every photo is re-encoded to WebP without metadata at 320, 800,
    1600 or 3200 px; the stored original is never sent, and a photo that
    can't be re-encoded, or a busy server, answers 503. Clicking it
    opens a full-screen viewer with arrows and the arrow keys. Clicking the
    photo there magnifies it where it was clicked, so the label can be read;
    moving pans, and a second click or Esc zooms back out.
  - **Filters.** A search box (it matches every part number in a product,
    not only the label shown, from 1.501.2) plus filters by category and spec
    (`lib/shopFacets.ts`):
    - RAM: generation, capacity, speed, module type, rank, use and brand.
    - SSD and HDD: capacity, interface, form factor and brand.
    - Everything else: brand.
    - Every category: condition.

    Values in one filter widen the results (DDR4 or DDR5); filters together
    narrow them. Each value shows how many parts it would match given the other
    picks. A filter with a single value is hidden, and sizes sort by magnitude.
    Picks show as removable pills with Clear filters. On a phone the filters
    open in a sheet. Cost, sell price, PO, warehouse, people and line ids are
    never sent.
  - **The offer** (`POST /api/public/catalog/:token/offer`). The cart is kept
    in the buyer's browser and has a page of its own, `/shop/<token>/cart`
    (1.500.0): every item with its photo, stock, quantity, price and subtotal,
    the total at the buyer's prices, and the contact form beside it. The
    browser's Back returns to the list as it was left. Each line has a quantity
    (up to what is free; the box takes what is typed and settles it on leaving
    the field, from 1.501.2) and an optional target price per unit in USD. Name and email are required; phone,
    company and a note are optional. Availability is checked again on submit:
    a 409 brings the cart down to what is left and asks the buyer to look again.
    The offer becomes an **Inventory offer** in Leads ▸ Website with an items
    table and the total at the buyer's prices. It also raises the in-app
    notification and Telegram lead alert, and is answered from the
    recycleservers mailbox. It can't become a PO or a sell order from there.
  - **Buyers and Customers** (1.500.0, changed in 1.501.2 and v1.511.7). An
    offer is never linked to a customer by itself, since anyone can type any
    email (v1.511.7, RS-700). When the email matches a customer on file
    (case-insensitive), the Telegram alert says "Email matches customer X (not
    verified)" and the lead shows the match with **Link to X**. A manager presses **Save as
    customer** on the lead (`POST /api/web-submissions/:id/customer`), which
    creates the customer, named by the company or else the person and tagged
    New, or links one filed since. A new sell order no longer starts on the
    first customer in the list.
  - **Limits.** Same as the website forms: the hidden trap field, 5 offers a
    minute per address, and the shared daily ceiling. Browsing allows 60 reads a
    minute per address. The catalog endpoints also answer the marketing-site
    origins without credentials, for a future home-page section on
    recycleservers.com.
  - The tokenised vendor bid portal this replaces was removed in v1.191.0
    (RS-130): no bid was ever placed, and its shared link showed every vendor
    the others' bids. There is no "my offers" view here for that reason.
- **The public forms have a daily ceiling and their own CORS** (v1.195.0).
  Together they accept 300 submissions or 2 GB of photos per UTC day
  (workspace settings `public_form_daily_submissions` and
  `public_form_daily_bytes`), then answer 429 until midnight UTC. The per-IP
  limit keys on the visitor's real address, with IPv6 grouped by /64; until
  v1.195.0 every request looked like one of a few Cloudflare servers. One
  address gets at most 20 a day, so a single sender can't spend the shared
  budget (v1.195.1), counted per /64 for IPv6 since v1.200.1. An
  intake post is capped at 25 MiB and each photo at 15 MiB. A photo over 40
  megapixels, or one whose image header can't be read, is refused with a 400
  instead of being stored as is, whatever its size since v1.200.2. Staff
  uploads keep sharp's own, much higher, ceiling (v1.195.1). The daily byte
  budget counts each incoming photo at most at the upload cap, the most its
  stored copy can take (v1.200.2). The two form routes answer the
  marketing-site origins without credentials; those origins get no CORS
  anywhere else.
- **Spam and archived submissions are deleted after 30 days** (v1.195.0),
  together with their photos in R2, by a daily job. A row whose photo delete
  fails is kept, so the next run retries it. A converted submission is never
  deleted, even archived later (v1.200.1): it is the PO's record of who sold
  the lot.
- **A submission carries its email conversation** (v1.209.0).
  - **Sending.** The thread reads like a mail client: the subject on top,
    earlier messages folded to one line (sender, snippet, date, any problem),
    the newest open with its From / To. A manager writes the reply in a draft
    showing the From / To / Subject it will go out with. It goes out from a
    shared company mailbox, a Lark box set by `MAIL_USER` and
    `MAIL_PASSWORD`. recycleservers.com quotes use their own box when
    `MAIL_QUOTES_USER` and `MAIL_QUOTES_PASSWORD` are set (v1.424.0).
    - A ram4cash sell request is sent as "ram4cash" with the subject "Your
      sell request WS-nnnn · ram4cash.com".
    - A recycleservers.com quote is sent as "Recycle Servers".
    - The first sent reply moves a `new` submission to `contacted`.
  - **Receiving.** Every two minutes the backend reads the box's INBOX over
    IMAP, read-only, so nothing in Lark changes. With a quotes box set, it reads
    both, each from its own position. It attaches a customer's
    answer to the thread only when the answer replies to a message the ERP
    sent: its `In-Reply-To` or `References` names one of our Message-IDs.
    A WS id in the subject is not enough, because ids are sequential and a
    From address is easy to forge. A customer who writes a fresh email
    instead of replying stays in Lark. Mail whose From names more than one
    address is ignored. Other mail is never downloaded. Lark keeps the
    ERP's Message-ID and files each sent reply in its Sent folder (checked
    against the live box).
  - **What the thread shows.**
    - Each answer shows its sender address, with a warning when that isn't
      the submission's address or Lark's DMARC check failed.
    - Quoted history is folded away.
    - Attachments are listed by name, to open in the mailbox.
    - A reply notifies managers, except on spam.
    - Every send shows as sent, not sent (with the server's error), or "not
      confirmed" if the backend died mid-send.
  - **Without the two variables** mail is off and the page keeps its
    reply-by-email link. `/api/health` reports `providers.mail` as `smtp`,
    `stub` or `off`.
  - **A test-recipient list** (v1.209.2). With `MAIL_ALLOW_TO` set, the server
    mails only the listed addresses or domains.
    - **Other recipients:** the draft says so, Send is disabled, and the API
      answers 403 without recording anything. The draft carries a "Test list
      only" chip.
    - **Non-production Railway environments:** mail stays off unless the list
      is set. Dev's data is a copy of prod, so its submissions are real
      customers.
    - **Health:** `/api/health` adds `providers.mailRestricted`.

## MCP and OAuth connectors

`/api/mcp` is Bearer-only and CSRF-exempt. Tools: market read/write, sellable
inventory search, sell-order reads, sell-order draft creation, the WeChat
market report, and reads of the dashboard, accounting, banking, purchase
orders and inventory. `docs/mcp.md` is the setup guide.

- Connectable from both Claude and ChatGPT (v1.46.0).
- **Interactive consent lets the user choose which permissions a connector
  gets** (v1.48.0), ceilinged by role: a manager can grant any scope, everyone
  else keeps `market:read` only (v1.67.x). Manager-minted service clients are
  exempt. The phone shell shows the same consent screen (v1.239.2). Demoting a
  manager ends their connector tokens and unredeemed codes at once (v1.392.1),
  instead of letting manager scopes run to the access token's expiry.
- **The consent screen describes each permission in full** (v1.504.1): under
  every label, a line says what the scope opens (which records it reads or
  writes, and what it can't do), in English and Chinese.
- Purchasers can reach the connect page (v1.66.0).
- **Sell orders over MCP** (v1.504.0, `sellorder:read`, `mcp/tools/sellOrders.ts`).
  Claude or ChatGPT, connected through OAuth by a manager, can read sell orders.
  Every list answers in full, so an assistant never shows a slice as the whole:
  - `list_sell_orders` returns every order matching status, customer, a
    creation-date range and, on request, archived orders, with `count` as the
    true total and no paging.
  - `get_sell_order` returns one order's header, totals, status notes and every
    line, in USD and the order's currency.
  - `search_sellable_inventory` returns every match unless the caller passes
    `limit` (before v1.504.0: 20 by default, at most 100).
- **The ERP's books over MCP** (v1.508.0, `mcp/bridge.ts`,
  `mcp/tools/bridged.ts`). Three manager-only scopes open 22 read-only tools
  that answer through the UI's own GET routes, as the connector's user, so an
  assistant's figures match the screens:
  - `finance:read`: the dashboard (realized revenue, cost, profit, commission),
    the accounting ledger and its summary, bank and PayPal transactions with
    their reconciliation, internal transfers, FX rates, and the ledger and
    payments behind one PO or sell order.
  - `po:read`: purchase orders, one PO in full with its history and review
    checks, and inbound packages.
  - `inventory:read`: inventory lots and products, a part's history, the event
    feed, transfer orders and the reference lists.

  List tools follow every page themselves and return the whole list. Only past
  ~300 KB do they stop, saying so and giving the cursor to resume from. A
  manager's role preview doesn't carry over to the connector. Connectors that registered with every scope got the three
  added (migration 0293), so reconnecting is enough.
- **The rest of the business over MCP** (v1.511.0). Three more manager-only
  scopes, 32 more read-only tools on the same bridge, so an assistant can
  answer about any part of the ERP:
  - `crm:read`: customers, suppliers, after-sales cases and their totals, and
    the website enquiries with their messages.
  - `leads:read`: Reddit leads and buyers, the Reddit tracker's matches and
    stats (live from the tracker; they say so when it is down), Facebook
    Marketplace chats (photos as counts, never the signed links) and the eBay
    desk's listings and sales.
  - `ops:read`: actions and their history, the activity log, Home and the
    fleet's stats.
  - `sellorder:read` also gains sell-order stats, history and a packing list.

  Migration 0295 gave these scopes to connectors that registered with every
  scope, so reconnecting is enough.
  From v1.512.3 (RS-691) a tool drops what a scope the connector wasn't granted
  guards, and says what it left out (`withheld` / `withheldAreas`): activity
  ledgers each need their own read scope, Home's bank, ledger and commission
  money needs `finance:read` (commission also `po:read`), supplier spend needs
  `po:read`, and a lot's sell orders and eBay listings need `sellorder:read`
  and `leads:read`. `list_transfer_orders` defaults to every status, and
  `list_sell_orders` dates, like Inventory ▸ Data's ages, are Denver days.
- **Read-only SQL over MCP** (v1.511.0, `erp:sql`, opt-in). `erp_sql_query`
  runs one SELECT, for questions the other tools can't answer, and
  `get_erp_schema` lists what it can see. It logs in as its own database role,
  `mcp_reader`, which can read only an allowlist of tables and columns.
  Passwords, tokens, keys, settings, files, proxies and exit IPs are never on
  it. Each query is read-only, stops at 10 seconds and returns at most 2,000
  rows, or about 1 MB; a single row over 1 MB is refused, and functions that
  build unbounded values (repeat, json_agg, string_agg and similar) are
  refused (v1.512.1, RS-690). Since v1.517.1 `format`, `concat`, `||` and
  the other value-doubling functions are refused too, so a query returns
  name parts as separate columns rather than joining them; a function name
  inside a string literal no longer trips the filter. The consent page leaves the scope unticked, the
  server grants it only when it was ticked there, service clients can't hold
  it, and no existing connector was given it.
- **Settings ▸ Connectors lists the MCP tools you can use** (v1.508.0). Every
  role sees a reference grouped by permission, with each tool's description,
  as the agent reads it, and its parameters. It is built from the server's
  own registry and filtered by what that role's consent can grant. A manager
  sees every tool, a purchaser only the two market-price tools, and the eBay
  operator none.
- `wechat:write` (v1.312.0) is for memtrade's service client, which pushes the
  WeChat market report. Self-registration never grants it, even to a client
  that names no scope; a manager mints it under Settings → Connectors.
- **WeChat market over MCP** (v1.487.0, `wechat:read`, `mcp/tools/wechat.ts`), so
  Claude or ChatGPT can read memtrade's report. A manager can grant it;
  anyone else's consent drops it, because the posts carry traders' names and
  numbers. Connectors that registered with every scope got it added to
  their client (migration 0259), so reconnecting is enough. Six read-only tools,
  and two that refresh the report:
  - `wechat_list_report_days`.
  - `wechat_get_market_day`: Claude's notes, totals, mood, top traders, and
    the board lines, filtered by terms, brand, DDR, capacity, speed and form
    factor. Each line has its bid, ask, day-over-day move in percent and spread.
  - `wechat_market_movers`: risers, fallers, most wanted, most offered and
    tight supply.
  - `wechat_get_line_history`.
  - `wechat_get_line_posts`.
  - `wechat_get_activity`.
  - `wechat_refresh_day` (v1.516.0): the page's Run now / Re-run. With no
    date it asks memtrade to read the day in progress up to now; with a
    stored past date, to rebuild that day. memtrade picks it up within about
    a minute and pushes the day back. It changes no data by itself.
  - `wechat_get_refresh_status` (v1.516.0): queued, running, done or failed,
    when memtrade last polled, and the stored day's `readThrough`.

  Moves and spreads compare within one price bucket only, as on the page.
  Each description explains the day naming and the buckets.
- `pool:write` (v1.434.0) has the same limits and is for the `fb-pool-add`
  skill's service client. It opens one route,
  `POST /api/facebook-pool/push/accounts`, which adds a batch all-or-nothing,
  always as `available`, and answers with each account's `#` and uid but no
  secrets. Adding starts no Facebook login. The pool's activity log names the
  client as the actor.
- Per-tool gating lives in `TOOL_SCOPES` and filters both `tools/list` and
  `tools/call` — a connector missing tools has a scope problem, not a missing
  tool.
- Tool failures answer as normal results with `isError: true`, not JSON-RPC
  errors; only protocol failures are errors. Every tool ships MCP
  `annotations`, without which clients label read-only tools destructive.
- When two reference prices share a part number, `get_market_value` and
  `set_market_price` use the most recently updated one, like the scraper push
  (v1.219.1).
- DCR is open by default, rate-limited per IP (per /64 for IPv6 since
  v1.200.1) and globally. Before anyone signs in, `/oauth/authorize` answers a
  self-registered client's request errors in place rather than redirecting to
  its URI (v1.392.1), so an ERP link can't bounce a stranger to the registrant's page;
  a parked consent is readable only by the user who parked it. A registration names at most 10 redirect URIs of up to 2048
  characters each (v1.239.2).
- **Consent says where the code goes** (v1.195.0). Any app can register itself
  under any name, "Claude" included. The consent page therefore names the
  redirect host and marks a self-registered client **Unverified**. The
  Settings connector list shows each client's redirect URIs and the same
  badge. `/oauth/token` and `/oauth/revoke` refuse past 60 calls a minute per
  client and 120 per client IP.

## AI scanning and OCR

- **AI providers and models are switched in the UI** (v1.474.0, desktop,
  managers). **Settings ▸ AI models** holds the providers' API keys
  (OpenRouter, Anthropic for Claude, OpenAI; v1.475.0) and picks the model for label scan, receipt reading, PayPal
  screenshots and serial numbers, each with a provider dropdown and a
  model dropdown that lists only that provider's models. A row left on
  Default uses the default model. With none chosen there, a read uses a
  default model of the first provider with a key (v1.479.0; before, the
  server's `AI_MODEL`). A change takes effect within a minute, with no redeploy. A
  provider without a key can't be picked. The same two dropdowns pick the
  PO AI review's model and the Reddit tracker's evaluator model, which can
  now run on Claude or OpenAI directly as well as through OpenRouter.
  - **API keys are pasted on the page** (v1.475.0). A key is tested against
    the provider before it is saved, stored encrypted, and shown again only
    as its last four characters; Remove deletes it. Each save is
    pushed to the Reddit tracker, whose workers use it within a minute.
    Saving or removing a key reloads the model settings, so a default the
    server pinned for it is kept by the next Save (v1.501.2).
    Since v1.475.1 the key is stored before the push; since v1.493.2 Remove
    deletes the key and records the removal before pushing it; when the tracker can't be reached the row says
    so, the removal is remembered, and **Retry sync** pushes it again
    (`POST /api/ai/keys/:provider/sync`). Since v1.518.2 (RS-718) the row also
    says so when the tracker holds a different key than the one saved, and an
    ERP whose database is a copy of production (dev) never changes the
    tracker's keys. Remove is refused while a model
    picked on this page or for the PO AI review still needs that provider,
    and the message names those settings. Since v1.493.0 (RS-630) it is also
    refused while the Reddit tracker's live model, or the candidate model of
    a prompt on trial, runs on that provider (the message names Monitors ▸
    Reddit), and while a configured tracker can't be asked: the tracker
    holds a copy of the key and judges posts with it. A saved
    key the server can't unseal (FB_POOL_KEY changed) shows as unreadable and
    counts as no key. Saving a model, the PO review's included, is refused
    when its provider has no key. Choosing a provider preselects only a model
    the row can use (one that reads images, or the evaluator's strict JSON),
    else leaves the model empty; OpenRouter's `~…-latest` aliases are not
    listed. The nightly prod→dev copy empties the pasted keys.
    Saving or removing a key never changes which model runs (saving
    v1.490.5, removing v1.493.2): when another provider also has a key and no
    default model is chosen, the model in use is written into *Default model*
    first, and on a save the row says so. The removal's check and its delete
    are one step, so a model can't be saved onto a key that is being removed.
    An OpenAI key that may not list models (a restricted project key) is
    saved with a note; the pickers then offer no OpenAI model, and the
    default still works.
  - **Keys and the default model are set only on this page** (v1.479.0,
    RS-612). The server's old `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`,
    `OPENAI_API_KEY` and `AI_MODEL` / `OPENROUTER_OCR_MODEL` are imported
    once, at the first boot after the upgrade: each key appears here as a
    saved key (last four, Remove, Retry sync) and is pushed to the Reddit
    tracker, and `AI_MODEL` fills an empty default model. After that they
    are ignored, so a key removed here stays removed and the variables can
    be deleted. The Reddit tracker imports its own key variables the same
    way, once per provider.
  - With no key saved, production refuses AI reads (the scanner shows
    its "AI recognition unavailable" message) instead of returning the
    demo stub's canned data.

- **Label scanner for SSD lines**, gated by `categories.ai_capture` (v1.96.0),
  with high-res capture and client-side MozJPEG compression (v0.1.1).
- Mobile QR/serial scanning: a button on the serial-number field (v1.83.0),
  single-shot — capture, confirm, auto-close (v1.83.2).
- **AI read for damaged codes** (v1.192.0): the serial scanner on the phone
  Submit form has a QR / AI switch (opens on QR). In AI mode a shutter sends
  the framed shot to `POST /api/scan/serial`, the vision model picked for
  serial numbers on Settings ▸ AI models reads the *printed* S/N, and the read is shown with Use /
  Retake — never auto-added. Nothing is stored. The Shipping tracking scan has
  no switch.
- **Serials are chips, in both shells** (v1.126.0): scanned, typed or pasted,
  each one deletes whole via its `×` or a two-step Backspace. The stored value
  is unchanged, and text typed but not yet chipped still counts toward the
  DDR5 / count-vs-qty rules.
- The scanner **says so when AI recognition is unavailable** and names the
  escalation (v1.97.2), and won't take a purchaser's name for a RAM brand the
  model couldn't read (v1.106.0). The confirm dialog's photo **opens
  full-screen** on tap, and the prompt **stops once a real brand is picked** in
  the line's own Brand select — `Other` and off-catalog still ask (v1.126.0).
- An item's specs are editable from the item itself, and a **blanked dropdown
  clears the field** — including the numeric ones, RPM and health (v1.114.1).
- Receipt auto-rename runs only on images, never spreadsheets or PDFs.
- **A scan that times out retries itself once** before showing the field an
  error (v1.123.1). A slow turn used to surface on the phone as "OCR failed",
  and the human re-shot the same label. Only timeouts retry; an error from the
  model still fails immediately. Every attempt on one scan shares a single
  45-second budget, so a scan cannot spend two full timeouts on the model.
- **Scan a whole sheet of RAM at once** (v1.178.0, RS-109). **New order →
  Scan RAM sheet** takes one flatbed page of sticks, either from the office
  Canon through the local scanner bridge (`auto_ram_scanner`, loopback
  `127.0.0.1:47811`) or from an uploaded image.
  - The page is split into one crop per stick in the browser
    (`segmentRamSheet` in `@recycle-erp/shared`), and each crop goes through the
    same `/api/scan/label` RAM pipeline as a single photo.
  - The dialog shows the page with numbered outlines, and each stick with its
    fields, confidence and whatever is still missing. Sticks lying against each
    other are flagged rather than silently read as one.
  - Purchasers set qty and cost, with an apply-to-all cost. Identical part
    numbers combine into one line. The lines arrive unconfirmed, with their
    scan image, so the usual blockers name anything the label couldn't supply.
  - **Each row on the new order shows its label photo** (v1.183.0, RS-117). The
    items table puts a 40px thumbnail of the scan (or first saved photo, `+N`
    when there are more) after the item name. Clicking it opens the full-screen
    viewer without selecting the row. This works for single scans and for rows
    the label couldn't fill.
  - **The dialog shows each stage live** (v1.180.0, RS-114).
    - A step row runs Connect → Scan page → Find sticks → Read labels.
    - While the printer works, the page sweeps and the dialog shows elapsed
      seconds and an estimate bar. Each stick's outline pulses while its label
      is read, and its row fills in from a placeholder.
    - **Cancel scan** deletes the printer's job.
    - Failures say what to do: bridge not running, printer asleep, scanner busy.
    - Clicking a stick's picture (or its box on the page) opens it full size.
    - The chip re-checks a stopped bridge on its own every 5 s.
  - **Scanned sticks save to the PO straight away** (v1.182.0, RS-116), as a
    confirmed line does.
    - Every stick that passes Confirm's rule (required fields, brand
      confirmation, DDR5 serials) is saved in one go when **Add** is clicked.
      The first save creates the draft PO.
    - A stick whose part # contradicts its specs is asked about first, as its
      Confirm would be (v1.247.2). Cancelling holds that stick and every later
      one in question unsaved, and the message counts them.
    - The rest stay on the page, marked **Not saved**, and a message says what
      they still need. The Status column shows **Saved** for lines that are on
      the PO.
    - Deleting a saved line also removes it from the PO (this applies to
      hand-confirmed lines too).
    - Editing a saved line in its drawer marks it **Not saved**, and Submit
      writes the edit along with the new lines (v1.446.0, RS-570). A reload
      warns before it is lost. Before that, the drawer took the edit but
      nothing sent it, so the PO kept the old values.
    - Saves run one at a time, and Submit waits for an auto-save in flight, so
      there is never a second PO or duplicate rows.
    - The scanner bridge scans at the scanner's highest flatbed resolution,
      which it reads from the scanner, and the dialog shows it.
  - **Scans add up** (v1.181.0, RS-115).
    - Each new scan or upload adds its sticks under its own "Scan N" group,
      numbered on from the last stick. **Scan next page** continues the pallet.
    - A group can be removed, and **Clear all** empties the table.
    - A scan whose part numbers were all read before is flagged as possibly the
      same sheet twice, because combining identical part numbers would
      double the qty.

- **Desk scanner: a live camera in the desktop line drawer** (v1.184.0,
  RS-119). Meant for an iPhone on an overhead arm used as the Mac's webcam
  through **Continuity Camera**; any webcam works.
  - **Camera** under the AI label dropzone swaps it for the live feed. The
    iPhone camera is picked by itself (its separate Desk View device is
    skipped); another can be chosen, and the choice is remembered by device
    label (`scan.cameraLabel`).
  - **The box follows the stick** (v1.185.0, RS-121). It snaps around the
    stick found by its green PCB and glides with it (solid border); with no
    stick found it's a wide dashed default box. Small detection jitter doesn't
    move it, and a missed detection or two doesn't make it flicker.
  - **No click to capture.** Four times a second the browser checks the inside
    of the box at native resolution: text-like edges in view, nothing moving,
    and focus at its peak. Three such samples in a row (~¾ s) capture one
    full-resolution frame, flash, beep, and scan it through the same path as a
    dropped photo (`lib/deskScan.ts`).
  - **One scan per placement.** A still scene fires once; the next capture
    needs the scene to change (stick lifted, or a new one). Captures are at
    least 3 s apart. So a failed scan never loops on the same frame and burns
    the 20/min scan limit.
  - **Only the stick is sent** (v1.184.1, RS-120). The captured frame is
    searched for the green PCB (`findRamStickInPhoto` in
    `@recycle-erp/shared`), and just the stick — padded so the gold fingers
    survive, turned upright if it lies vertically — is scanned and becomes the
    line's scan photo. Desk, cloth and hands are left out. A non-green PCB or a
    steeply tilted stick isn't found, and the whole frame goes up instead.
  - A readable scan closes the camera, so swapping sticks can't overwrite the
    line; an unreadable one leaves it open to re-seat the stick. Brand-confirm
    **Retake** reopens the camera when the scan came from it.
  - **Open camera automatically** (`scan.deskCamera`) starts every scanless
    line's drawer with the camera live, so a pallet goes stick → fields →
    Confirm → next line.
- **A RAM line is checked against its own part number** (v1.243.0, RS-228).
  `decodeRamPart` (`shared/ramPartDecode.ts`) reads the makers' numbering
  schemes — Samsung, SK Hynix, Micron/Crucial, Kingston (retail and HP OEM),
  G.Skill, Corsair — and gives only the fields the number fixes. OEM numbers
  with no spec in them (Kingston `9995…`, `KKRVFX…`) decode to nothing.
  - **Readout:** under Part # (desktop drawer, phone form) the decoded spec,
    with the module family marked: `M393A2K40`BB1-CRC0Q → Samsung 16GB DDR4 ·
    Server · RDIMM · 1Rx4 · 2400.
  - **Fill:** typing or scanning a part # fills blank specs. Picked or scanned
    values are never replaced; the part # a line opened with never fills.
  - **Every save asks** when a named field contradicts the part #: use the
    part #'s specs, take a corrected part #, or keep as entered. The readout
    has a per-field fix. Since v1.247.2 that is every save of a RAM line, not
    only the drawer's Confirm and the phone form: Submit order and adding the
    next line on a new PO, the RAM sheet's auto-save, Save on the PO page and
    the inventory editor's Save. A save over several products asks product by
    product, naming each; cancelling a question stops the save.
  - **Asked once per disagreement** (v1.247.2): keeping one as entered is
    recorded on the line, so Submit or Save doesn't ask again what the drawer
    asked, and fixing one field doesn't reopen the others. A saved line's own
    disagreements count as answered: editing its price or qty doesn't ask,
    changing a spec or the part # does. Recording the answer alone doesn't
    make a PO line an edit.
  - **Misreads:** a part # that decodes only one look-alike character away
    (O/0, HMAA/HMA8, PZ/PDZ…) is decoded through that reading with a button to
    correct it, and when the form disagrees, readings that agree with it are
    offered. One that decodes only through a look-alike may be a scheme the
    decoder lacks, so nothing fills from it or rewrites it unasked; and when
    two readings both decode further, neither is picked (v1.247.1).
  - **Label scans cross-check themselves:** a RAM scan whose part # is one
    misread from agreeing with the label's printed specs comes back corrected;
    blanks are filled from the part #; a contradiction that remains is shown
    with Retake (desk camera stays open; RAM sheet offers a re-read). On the
    desktop drawer the scan owns what it wrote: a part # typed or read
    afterwards fills blanks only (v1.247.1).
  - Compared loosely where the trade does: DDR3 speed by MT/s (`12800` =
    `1600`), and a DDR4/DDR5 speed printed as its PC4/PC5 rate the same way
    (`25600` = `3200`, v1.247.1); consumer kits per stick
    (`F4-3200C16D-32GVK` → 16GB), Kingston kits too (`KVR26N19S8K2/16` → 8GB,
    v1.247.1).
  - Also read since v1.247.1: Kingston DDR3L (`KVR16LR11D4/16`,
    `KCP3L16SD8/8`) and SK Hynix VLP RDIMMs (`HMA81GV7AFR8N-VK`).
- **Chip # fills itself from the part number** (v1.186.0, RS-122). Once a
  part number's chip # is on record, a RAM line never needs it typed again.
  The map is learnt from past PO lines (`POST /api/market/chips`): the chip #
  recorded on the most POs for the canonical part number wins, ties go to the
  newest, and archived POs don't count. It is workspace-wide, so a purchaser
  benefits from everyone's lines.
  - Typing or scanning a part # (desktop drawer, desk scanner, phone form)
    fills a **blank** chip #. A chip # the user typed is never replaced.
    Clearing a filled chip # keeps it clear.
  - Opening an existing line doesn't fill, so an untouched PO never turns
    dirty or goes back to Draft. Read-only lines never fill.
  - **Scan RAM sheet** fills known chips before its auto-save, so a Micron
    stick whose part # is on record saves at once.
  - **For Micron the suggestion is a die code** (v1.231.0, RS-209). Before
    that, each stored chip carried its own date code, so the "most POs" vote
    picked one stick's marking. One part number can still ship with
    different dies (`MTA16ATF2G64HZ-3G2J1` is recorded with WSM and VPP), so
    check the suggestion against the chip.

> Which provider and model a read uses is set on Settings ▸ AI models
> (below, v1.474.0): OpenRouter, Anthropic or OpenAI, with keys pasted there
> (since v1.479.0 only there). With no model chosen, reads use a default
> model of the first provider with a key: **`openai/gpt-6-luna`** through
> OpenRouter (v1.181.0, RS-115; `google/gemini-2.5-flash` before), else
> `anthropic:claude-sonnet-5-5`, else `openai:gpt-6-luna`. Until v1.479.0
> the server's `AI_MODEL` came first; it is now imported once into the
> default model. It
> reads 300 dpi flatbed scans reliably
> but is weaker than Gemini on blurry/low-resolution images. With no key at
> all, dev and CI use a deterministic stub and production refuses the read.
> Switch models on that page, with no deploy.

## The two shells

- **Installed-app shortcuts and shared photos land where they say**
  (v1.258.7). The manifest's Submit, Inventory and Sell orders shortcuts and
  the share-target landing are real paths the hash router now reads as the
  route they name; on the phone, Submit opens the capture flow and a shared
  photo is scanned the moment the camera opens for the next new product —
  never for a rescan of an existing line — compressed first, and dropped
  when the capture ends (v1.258.9). The
  phone can zoom. Dialogs and phone sheets keep Tab inside them; proof
  uploads and item-type picks work from the keyboard; the phone's capture
  button and every hardware field have accessible names.
- **The desktop shell, made clearer** (v1.534.0):
  - Language, density and (for a manager) the role preview moved from the
    gear floating at the bottom right, which sat over row actions and
    footers, into a menu opened from the viewer's name at the foot of the
    sidebar. The language there says it is the viewer's own.
  - Keyboard: a *Skip to content* link is the first Tab stop; every control
    that takes focus shows a ring (the strong accent, also on black
    buttons); the small grey text was darkened to 4.5:1 on every surface.
  - Sign-in starts with an empty email on a device nobody has signed in on
    (it showed a made-up address); the last address used on the device is
    still filled in. The manager's role picker says what each choice does
    rather than repeating the role's name in a chip.
  - Settings opens on the section in its address and keeps the open one
    there (`#/settings?section=roles`), so a copied link lands on it. A
    member with only Account and Connectors reads a subtitle about their own
    account, not the workspace.
  - Settings ▸ General hides the notification switches, Auto-update FX and
    Fiscal year start, which the server stored but nothing read (RS-751
    builds them). Display language has its own card saying it is per user;
    the old copy said it applied to every user. Every field saves as it is
    changed or left, the model too (no Save button), and a *Saved* toast
    confirms each.
  - On Settings ▸ Roles, the Manager role's tabs all read *Can work*, with no
    *View only* or cost warning: those describe what granting a tab gives,
    and Manager works everywhere.
  - An Actions card's *About* picker starts on *All records*, searching every
    kind of record the viewer can link at once.
- **The RMB Flow is on the phone too** (v1.310.0): a Home link for managers, the
  book as a screen of its own, and the order's entries inside the PO page's
  Cost Payment and Commission folds. See [RMB Flow](#rmb-flow).

- **中文 reaches the busy screens** (v1.538.0). The PO and
  sell-order status chips, the stage rail and Home's pipeline, the category
  "Other", Inventory's subtitle, buttons, selection bar and quick view, the
  Inventory activity drawer, and the field names and values on Activity and
  the PO history read in Chinese. The backend's common refusals ("Not found",
  "Forbidden", "invalid body", "Order is archived…") are shown as a sentence
  in the viewer's language (`lib/apiErrors.ts`); in English a specific
  `detail` from the backend still wins. List dates no longer wrap to two
  lines ("12月 / 20日") at 1280px.
- **One button, one empty state, distinct icons** (v1.538.0).
  `components/Button.tsx` has primary, secondary, danger, accent and ghost
  variants; Clients' buttons now use it (its old `btn-primary` class didn't
  exist, so they rendered as plain outlines), and the red-filled confirm
  buttons in sell orders and packing are the one danger style: an outline
  with red ink. `components/EmptyState.tsx` is the shared empty list (used on
  Transfers and After-sales so far). No two sidebar entries share an icon.
  Wide desktop tables keep their first column pinned while they scroll
  sideways, with a soft edge where content has slid under it and at the far
  edge while more is to the right. The frontend test run fails a change that
  adds a literal font size or a `var(--token, #hex)` fallback to a file
  (`tests/designLint.test.ts`, a per-file ratchet).

One bundle, two lazy-loaded shells chosen in `App.tsx`: viewport under 720px →
`MobileApp`; else `DesktopApp`. The third, the `/v/<token>` vendor portal, was
removed in v1.191.0.

- **The dev site warns that it is dev** (v1.512.0). On
  `inventory-dev.recycleservers.com` an amber bar is pinned above both
  shells, the login screen included, saying that everything done there is
  overwritten with production data every night (the `db-sync` copy). The
  bar comes from the hostname, so production and local `pnpm dev` never
  show it.
- **The shell is chosen once per page load** (v1.200.0). Resizing across 720px
  no longer swaps it, which used to unmount the page mid-edit. Instead a
  **Switch to phone / desktop layout** button appears at the top. It asks
  before discarding unsaved edits.
- **Leaving unsaved edits asks first** (v1.200.0). Escape, Cancel and Back on
  the desktop PO editor, the sell-order editor, the phone submit form, and
  desktop submit with unconfirmed lines ask before discarding, and so does a
  reload or tab close. A dialog closes on the backdrop only when the press and
  the release both land there, so a drag out of a field no longer shuts it.
  Since v1.200.1 the sidebar, the phone tab bar, record links and the
  browser's Back and Forward ask too, and so does backing out of a phone PO.
  The phone PO's order and products screens are one page, so moving between
  them never asks. A save that then navigates never asks. A refused Forward
  or typed address leaves the page where it was in history: Back still leads
  to what was behind it, and Forward to the refused page (v1.200.2).

- The desktop shell runs down to 720px. **Under 900px its sidebar folds to a
  64px icon rail** (v1.134.0) — brand mark, nav icons with their names on
  hover, avatar and sign-out — where it used to disappear and leave a
  split-screen window with no navigation at all.
  **At any width the user can fold it to the same rail** with the toggle in
  the brand row (v1.208.0). It is a per-user preference (`sidebar.folded`), so
  it follows the user across reloads and devices. Under 900px the rail is
  forced and the toggle hidden. In the rail every link keeps its name for
  screen readers, and Submit order shows only its green `+` badge (v1.271.2).
- **The sidebar has a second level** (v1.207.0). A parent entry opens while
  you are on one of its pages and is one row with a › caret everywhere else;
  clicking it opens the first child the viewer may open. The parents: **Leads**;
  **Inventory**, holding Stock and Data; **Sell orders**, holding **Orders**
  (`/sell-orders`) and **After-sales** (`/after-sales`) (v1.531.0); **Oversight ▸
  Accounting** (v1.317.0), holding **Payments** (`/payments`, lit on Internal
  transactions too) and **RMB Flow** (`/accounting`); and **Oversight ▸
  Monitors**, holding **Facebook** (`/fleet`), **Reddit** (`/tracker`) and, since
  v1.312.0, **WeChat** (`/wechat`). A parent's pages print its breadcrumb as
  the page-sub. In the icon rail the caret hides and the open children show
  as icons.
- **Menus and record references are real links** (v1.144.0). The sidebar,
  the Analysis tab strip, the phone tab bar and Home quick links, and
  every PO, sell-order or payment id shown on another page — the inventory
  lots table, the item page, payments rows and match suggestions, shipping,
  the sell-order list, the client drawer — are anchors with the
  hash written out. A plain click still routes in place (the back button keeps
  working); ⌘/ctrl/middle-click and "Open in new tab" open the record in a
  new tab. The PO page's "Open payments" lands on the list focused on that
  PO. Sell-order links stay desktop-only: the phone shell has no sell-order
  route.
- **A desktop tab offers a reload once a new build is live** (v1.221.0). The
  build writes `version.json` next to the bundle; a desktop tab reads it when
  it comes back into view (at most every 5 minutes) and, when it no longer
  matches the build it is running, shows the same "new version" toast the
  phone app shows for its service-worker update. A tab or iPad left open
  across a release would otherwise keep numbering against the new API with
  old code. The phone keeps its service-worker flow.
- **An iPad gets the desktop shell** — every iPad is at least 744px wide.
  Most desktop pages are built for a pointer; sell-order Pack mode (v1.218.0)
  is the one page laid out for touch. An iPad in Split View narrower than
  720px loads the phone shell, which has no sell-order routes.
- The mobile shell is a **PWA** with install onboarding, a service worker and a
  share target, scoped to mobile only (v0.1.1).
- **The phone makes no offline promise** (v1.541.0, RS-748). The install
  card no longer says the app works offline. A product, a submit or a draft
  that can't reach the server says **No connection** with a **Retry**; the
  product stays on the list unsaved until Retry sends it. Any other call that
  never landed says No connection too, not "Failed to fetch". A queue that
  saves offline is RS-750.
- **Phone fixes for purchasers and managers** (v1.541.0, RS-748):
  - The Orders list leads each row with what the PO cost (goods plus fees)
    and labels the profit, which reads "—" until a line is priced. The whole
    card is one link; a purchaser's own list drops the owner coin.
  - A PO's action bar holds the total, a **More** button (Download Excel,
    Archive or Restore, Delete, in a sheet) and the next step as its primary
    button, or Save while there are unsaved edits.
  - Buttons, chips, check rows, segmented controls and dialog buttons are at
    least 44px.
  - Profile's lifetime stats read **POs submitted** (not drafts or archived),
    **Profit on sold** and **Commission on sold**, with a line saying the last
    two count only closed sell orders. `GET /api/me` adds `stats.orders`. The
    notifications sheet no longer points to Profile ▸ Notifications, which
    opens it.
  - The product form starts at Qty 1. **Save & add another** keeps the
    category and opens a blank form for the next one. A refused save outlines
    each missing field, says so under Qty and Unit cost, and scrolls to the
    first; a missing Part # is marked the same way instead of a dialog. The
    review header shows the running total, and the PO's Products screen shows
    each line's Part # beside its specs.
  - Without a camera the capture screen says *Camera unavailable* and makes
    Upload the main button; it no longer draws a pretend label. Its buttons
    have accessible names.
  - A refused request's error no longer prints a request id; only a server
    fault does.
  - A manager's Home tiles for POs in review and Ready to Pay, and the Ready
    to Pay money row, open the Orders list filtered to that stage
    (`/purchase-orders?stage=`, the link the desktop list takes too). The
    manager's fifth tab is Inventory.
- **Phone and purchaser follow-ups** (v1.542.0):
  - The profile sheets' Cancel / Save / Done / Close, the Part # chevron, the
    serial scan button, the tour card's buttons and the PO's stage steps are
    44px targets; on the PO a whole stage column opens what it recorded.
  - Phone stage names are translated: the PO stepper and header, and the
    Orders status chips.
  - A manager's **Arriving today or tomorrow** and **Packages needing a hand**
    tiles open Shipping on just those boxes, the whole team's
    (`/shipping?show=arriving|needs`), with **Show all mine** to go back.
    **Sell orders to sign off**, which has no phone list, is drawn dashed and
    plain, not as a link.
  - The Orders header counts submitted POs by Profile's rule (no drafts, no
    archived), and a purchaser's **Any status** includes Done.
  - A purchaser's PO under review is marked view only: on the phone list and
    the desktop list (eye, not pencil), and on the desktop page, titled
    **Order** with a **View only** chip and no Cancel or Save until
    **Request change** (or a note to save).
  - Desktop Submit starts each product at Qty 1, and its save dialog is
    titled **Save as Draft**. The desktop PO list shows "—" for revenue and
    profit until a line is priced.
  - Profile's About row shows the running build's version, the one the About
    sheet shows. On the capture screens a toast drops in from the top, clear
    of Add product and Save & add another. Warehouse chips on order cards wrap
    instead of being cut off.
  - For someone who doesn't run the fleet (no `fleet.control`, so a
    purchaser), the Facebook account pool is **Leads ▸ Facebook accounts**,
    not under Oversight. Managers keep **Monitors ▸ Facebook**.
- **Tapping into a field no longer zooms the page on an iPhone or iPad**
  (v1.332.1). iOS zooms into any focused field under 16px and stays zoomed,
  and the phone's fields were 14px. Since v1.510.0 the phone's form fields
  are 16px, so most no longer trigger it; the serial-entry box and a few
  others are still smaller, so on iOS alone the viewport still caps the
  scale; Safari still lets a pinch go past it. Elsewhere the viewport stays
  uncapped, so the phone can still be pinch-zoomed (v1.258.7).
- **Keyboard focus is visible on every control** (v1.511.2, RS-692): a white
  gap and a solid teal ring on buttons, tabs, nav items and chips; form fields
  show a teal border with a soft halo.
- Mobile PO lists colour-code warehouse, status and owner with stable hashed
  hues (v0.1.3).
- On mobile, the PO edit screen **docks the four category add-targets above the
  action bar** (v1.109.0), so adding a second item no longer means scrolling
  past every item already on the order — the screen reopens at the top after
  each line, which made the in-flow row recede a little further with every use.
- All strings go through `useT()`; the app ships English and Chinese.
- **Escape closes only the top dialog** (v1.179.0). Desktop dialogs share one
  Modal. Escape dismisses the dialog on top and leaves the one or the page
  under it open, is ignored while a dialog is saving, and an autofocused field
  keeps focus when a dialog opens.
- User preferences (theme, list-view modes) flow through `lib/preferences.tsx`
  and persist server-side.
- **A deploy no longer breaks tabs that were already open** (v1.121.1). A
  content-hashed chunk that a release has replaced now 404s instead of being
  answered with `index.html`, and a tab that asks for one reloads itself once
  onto the current build rather than stalling on a skeleton.
- **Unknown paths are a 404** (v1.221.1). The shell is served only at `/`,
  `/authorize`, `/login`, `/share-target` and the PWA shortcuts; any other path — at the
  edge or through the service worker — gets a "Page not found" page instead of
  the app rendering whatever its `#/` hash names.
- **The load starts before the bundle does** (v1.122.0). A small boot script,
  injected ahead of the entry, preloads whichever shell the viewport is about
  to need and starts `/api/me`, `/api/lookups` and `/api/workspace` — none of
  which needs React — instead of leaving all four to be discovered after 255 KB
  of JavaScript has parsed.

## Observability

- **`/api/health` reports whether attachment storage is configured**
  (`providers.attachments`: `r2` or `none`, v1.258.8). In production a
  missing bucket refuses uploads with a 503 instead of recording a stub;
  a partial R2 configuration refuses to boot.

- Unhandled 500s write JSONL to `ERROR_LOG_DIR/errors.jsonl`, rotating at
  10 MB.
- **Client-side failures are reported** rather than lost: `ApiError` carries
  path, method and the backend's `X-Request-Id`, and `POST /api/client-errors`
  writes one greppable JSON line to stdout — capped at 5 per page load, deduped,
  and with vendor-portal tokens redacted (v1.105.0).
- **Error dialogs give the reason, never a status code** (v1.433.1, RS-558): the
  message is the response's `detail`, else its `error`, else a generic sentence,
  and the line below it is the method, path and request ID. The status and the
  machine code stay in the client-error log line.
- **Load timing is reported too** (v1.122.0): `POST /api/client-timings` takes
  navigation timing, LCP, and the request/refresh counts for the page load, one
  report per load. Numbers only, no paths — it is the answer to "the page feels
  slow", which until then had no evidence behind it either way.
- **Performance is exposed as Prometheus metrics** (v1.482.0). It replaced
  Settings ▸ Performance and its `perf_rollups` table (v1.418.0). `GET /metrics`
  is reachable through the Worker with the `METRICS_TOKEN` bearer, and the
  homelab Prometheus scrapes it into the `recycle-erp` Grafana dashboard. It
  serves:
  - `http_request_duration_seconds` and `http_requests_total` by method,
    matched route pattern and status.
  - `web_page_load_seconds`, `web_page_lcp_seconds` and `web_page_ttfb_seconds`
    by shell and page, from the browser's load reports. Only full loads count,
    and a path no page claims is `other`.
  - Node process metrics and the OCR, OAuth, MCP and market-write counters.

  Every series carries a `release` label, so two versions compare in PromQL.
  Labels hold no user identity, ids or raw paths. History is the homelab
  Prometheus's retention, 15 days.
- `/api/health` reports version, build date, commit and provider modes.
- **Ops alerts reach one Telegram group** (v1.322.0, v1.325.0). Everything
  goes to the "Homelab Alerts" group, each source in its own topic:
  - all seven Railway projects: deploy failed, crashed, out of memory,
    CPU/RAM monitor and volume alerts, triggered and resolved (v1.322.0);
  - the ERP uptime probe;
  - the relay's own check of the ERP from Cloudflare, every five minutes, for
    when Railway is what stopped: down after two failed checks, a reminder
    every six hours, and back (v1.529.1);
  - the reddit fleet: a worker down, a loop failing three times in a row,
    and every warn/error line as a minute digest. The watch's own failures
    to reach the relay stay out of that digest (v1.332.2). Since v1.481.0,
    also "evaluation stalled" when no post has been judged for the
    threshold set on the Reddit page;
  - homelab Prometheus (Alertmanager);
  - the Facebook fleet's ops alerts (worker down, session expiring,
    challenge) and deploy notices (facebook-tracker 0.13.15). The buyers'
    listings group now carries only listings;
  - failures of memtrade's daily WeChat market report.

  A Railway message names the project, environment, service and commit, and
  links to the deployment. The relay is a Cloudflare Worker, so alerts still
  arrive while Railway is down (`docs/agents/erp-ops.md`).
