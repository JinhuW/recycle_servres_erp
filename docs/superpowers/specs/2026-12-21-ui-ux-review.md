# Recycle Servers ERP — UI/UX review (2026-12-20)

Ten reviewers worked in parallel, each with its own headless Chrome, against the local stack at v1.532.1 with seed data. The review covered both roles:

- **Manager:** desktop at 1440, 1280 and 1024, plus the phone.
- **Purchaser:** desktop, plus the 390px phone PWA.

Area reports and screenshots are in `scratchpad/review/<area>/` (m1-home, m2-po, m3-inv, m4-sales, m5-fin, m6-leads, m7-settings, m8-system, p1-desktop, p2-mobile).

Severity: **P0** misleads users or puts the numbers at risk · **P1** real friction or inconsistency · **P2** polish.

---

## 1. Themes across the app

1. **Some screens say things that aren't true.**
   - "Submit order" saves a Draft, and the success toast says "submitted — added to inventory".
   - Sync with no bank connected shows a green ✓.
   - The General settings switches save but do nothing.
   - The install card promises offline capture, but adding a product offline fails.
   - Shipping "notifies the customer", but no notification exists.
2. **Money is shown without its currency or meaning.**
   - A EUR payment shows as "−$950.00".
   - A USD sell-order receipt shows only in ¥.
   - RMB Flow rates are rounded to 6.70, so the row maths doesn't add up.
   - "Marcus earns $120" / "Alex earns −$800" mix reimbursement with a negative or unpriced commission.
   - Profit is always green, even at −70%.
3. **Approval gates can be bypassed.**
   - On the PO page and on the phone, Mark as Ready to Pay skips the box check that Review mode enforces (two reviewers found this separately; confirmed in code).
   - Done goes through with commission unpaid.
   - A sell order can be Done with no payment.
   - Shipped orders stay editable.
   - After-sales resolves as "Undecided" with no amount.
4. **Destructive or money actions have no safety net.**
   - Payment Ignore is one click with no undo.
   - A payment links to a PO with a $221 mismatch without a warning.
   - Deleting an internal transaction asks no confirmation.
   - An ignore rule catches a disputed payment.
   - On the phone PO bar, Delete and Archive are icon buttons next to Download.
5. **The most important thing on a page is often off-screen.**
   - PO list: Status is column 13 of 13 and needs horizontal scroll.
   - Home: the review queue is clipped (the 2fr grid track is too narrow).
   - PO page: the status/next step sits below the cost tape.
   - Review mode: Approve is below the fold.
   - Sticky action columns cover money columns at 1280.
6. **Validation comes in three different styles.**
   - Blocking modals ("Can't save yet"), toast-plus-list, and raw server errors ("Something went wrong … POST /api/… uuid").
   - Asterisks don't match what is actually enforced (SSD Part #, Capacity).
   - Invalid fields are almost never highlighted inline.
7. **Developer language reaches managers.** "Set TRACKER_API_URL…", "EBAY_CLIENT_ID missing", `api_id/api_hash`, `evaluate_by_ai()`, snake_case statuses in Activity (`reviewing → ready_to_pay`), raw codes on website leads (`wipe`, `within-30`).
8. **Chinese mode is incomplete on the busiest screens.** Status chips (Draft / In Transit / Reviewing / Ready to Pay / Done / Awaiting pay), "Other", Inventory's subtitle and buttons, Activity field names, and backend error strings stay English. Dates wrap ("12月 / 20日") at 1280.
9. **Empty states and links lead nowhere.**
   - Reddit Pool says "every seller is claimed" when nothing was ever imported.
   - My leads → Pool → back again.
   - Fleet pool defaults to a filter that hides all rows.
   - Denied or unknown routes silently show Home.
   - Profile ▸ Notifications points to itself.
10. **The design system exists but isn't followed.**
    - The primary button is green, black or white depending on the page; Clients uses a `btn-primary` class that doesn't exist.
    - About 1,600 font sizes are off the type scale, and there are about 1,900 inline styles.
    - Six different danger styles.
    - About 20 empty-state classes and no shared EmptyState, PageHeader or KPI card.
    - The floating Tweaks cog covers row actions and footers on many pages.

## 2. P0 list

| # | Where | Problem | Fix |
|---|---|---|---|
| 1 | PO page (desktop) + phone PO, Reviewing | Mark as Ready to Pay ignores the box check (0/1 counted); commission becomes owed | Gate on the count, or confirm "0 of N counted — approve anyway?"; add a box-check row to the phone sheet (`DesktopEditOrder.tsx` `advanceTo`) |
| 2 | Submit (desktop + phone) | "Order submitted — added to inventory" for a PO still in Draft; leaving the page leaves orphan drafts | Copy: "Saved as Draft PO-x"; open the PO; one flow that ends in In Transit; resume the open draft |
| 3 | Submit drawer | SSD saved without required Capacity/Interface; Part # required but not starred | One rule: what's starred is what's enforced; prefill specs from the catalog part # |
| 4 | PO footer / Review mode | "X earns $120 / −$800" mixes reimbursement with commission on unpriced profit | Show Reimburse and Commission separately; show "—" until priced |
| 5 | Payments | EUR amount shown with $ (`fmtSigned` ignores currency, `DesktopPayments.tsx:1042,1293`) | `fmtMoney(amount, currency)` |
| 6 | Payments → Link | No mismatch warning, no ranking by amount, no undo | Show Δ in the picker; confirm above a tolerance; Undo toast |
| 7 | Payments Sync | "No bank connection configured" shows as a green success; empty list says "Nothing left to reconcile" | Warning toast + "Not connected" empty state |
| 8 | Ignore rules | Preview count ≠ applied count; a broad rule caught a disputed payment | Make the preview match; minimum match length; leave disputed rows out |
| 9 | Sell order, Awaiting payment | A USD receipt shows only in ¥; no balance due | Show in the order's currency + "Balance due" |
| 10 | Sell order, Done | Done with no payment linked, no warning | Flag it or require a receipt |
| 11 | Take dialog | Profit always green (`DesktopSellOrderDraft.tsx:386`); picker offers stock already committed elsewhere, then a raw backend error | Colour by sign; show committed stock in the picker and cap qty |
| 12 | Sell order, Shipped+ | Qty, price, customer and currency still editable | Read-only + "Amend" with a reason |
| 13 | Inventory after a transfer | In-transit units counted at the destination warehouse (DAL chip +2) | Count at the destination only once received, or label "(in transit)" |
| 14 | Settings ▸ General | Notification/FX/fiscal switches saved but read by nothing (`GeneralPanel.tsx:71-75`) | Build them, or hide them / mark "coming soon" |
| 15 | Reddit tracker (all 7 tabs) | Only "Set TRACKER_API_URL…"; Settings unusable | "Not connected" card in plain language; keep Settings usable |
| 16 | Phone Orders list | A $515 PO shows two unlabelled "$0" values | Lead with cost, label profit, "—" when there is no data |
| 17 | Phone offline | "Works offline" promise; adding a product offline fails with no retry | Queue locally + "Will sync" chip, or drop the claim |

## 3. Improvement ideas by area

### Manager — Home / Analysis / Activity
- Swap the Home grid tracks so the Review queue gets the wide 3fr column (`desktop.css:5037`). Hide KPI tiles that are zero, or collapse them into a single "all clear" line.
- One name for the analytics page. Today it is "Team numbers" / "Analysis" / "Team dashboard" / "Team performance".
- Split "Cashflow" into a "Cash in/out" chart and a "Profit on what sold" chart. Today cost is counted by order date and profit by last update, so the page looks like a loss.
- Activity: a readable label for every change kind (no `manager_changed` or snake_case), translated field names, and a single page scroll.
- Give managers their own Guide tour, separate from the purchaser one.

### Manager — Purchase orders
- PO page: put a stage chip and the next-step button in the header (or a sticky status strip); the stepper card moves below.
- Review mode: Finish and Approve in a sticky footer. Show the approval result before printing labels.
- PO list: Status next to Order ID; hide low-value columns below 1440 by default; rename "All" to "Open"; dates on one line.
- Done dialog: warn when commission is unpaid. The stage look-back should record the count result and any AI-review flags.

### Manager — Inventory / Market / Transfers
- A compact table density: product name and specs on one line, no "Short code: Not recorded". That is about 3× more parts per screen.
- Add Total cost and Margin/Market vs cost columns, and rename the current one "Unit cost".
- Print label from the stock list and the item page. Use "PO-1355 #1", not the UUID, as the lot identifier.
- Transfers: confirm on receive, allow partial receive per line, and make the manifest usable at a dock (To, part #/serial, signature lines).
- Market: a "Needs price" filter, unpriced parts sorted last, red only when materially over ceiling, the price popover prefilled with a live max-buy, and a dismissible help banner.

### Manager — Sales / After-sales / eBay
- Money state on the list and the order: Received / Balance due / Margin, plus a "Due" column, so Awaiting payment works as a collections list.
- Order the right column by stage (Draft: pricing; Shipped: tracking; Awaiting: payment), and lock commercial fields after Shipped.
- One status-change model: Confirm commits right away, as Mark shipped does. Name the dialog field for each step, with real invoice amount and due-date fields.
- Partial payments are neutral ("Remaining $X"), not a red error. Archive is a neutral button, not red.
- eBay: disable Publish until connected, with a link to connect; show cost and estimated net after fees on "Send to eBay".

### Manager — Accounting / Clients
- Format every amount in its own currency, show FX at 4 decimals everywhere, and put the currency in each column header.
- Undo toast for Ignore, confirmation before deleting a record, and keep the link popover from covering the row.
- Internal transactions: open a form first, not an "Untitled" record saved straight away; filter the picker to transfer candidates.
- Clients: validate inline, use a drawer like the rest of finance, link a payee to a client, and fix "1 people".

### Manager — Leads / Monitors
- One "Not connected" card pattern for monitors: what it does, who fixes it, and a link to Settings.
- Empty-state text that depends on *why* the list is empty (never imported / filtered / all claimed), with a single action.
- Website quotes: readable labels and a primary next step ("Save as client" / "Create quote"); one save behaviour per card.
- Plain-language labels with info tooltips in place of the fleet jargon; collapse the methodology text.
- One filter-chip component across Website, Fleet and Chats.

### Settings / i18n / accessibility
- Fix the misleading "View only" chip on the Manager role, and the "applies to every user" language copy (it is per user).
- One save model across Settings, with a toast; put `?section=` in the URL so sections can be linked.
- Translate status chips, "Other", Inventory strings and backend errors; stop dates wrapping at 1280.
- Focus rings on the black buttons and role list; muted 11px text from #81878D to about #6B7177 (3.6 → ≥4.5:1); a skip link.

### Purchaser — desktop
- Rename "Submit order" or make it actually submit; land on the PO with "Saved as Draft PO-x".
- PO list for purchasers: drop Submitter and pin Status.
- A "Returned to you" card on Home that shows the manager's note.
- Toast when a manager-only URL redirects ("Inventory is manager-only").
- An optional Client picker on Submit and at hand-off. Today Clients says "0 people you buy from".
- Honour the Default warehouse setting, which today falls back to Hong Kong.
- Open a Reviewing PO read-only, with "Request change", not live edit fields that revert it to Draft.
- Move Monitors ▸ Facebook under Leads, or hide it. Default Analysis to "since first PO".

### Purchaser — phone (field use)
- A single capture flow: products → warehouse/source/payment (prefilled) → Mark as In Transit.
- "Save & add another (same category)", Qty prefilled as 1, a running $ total on the review header.
- An offline queue.
- Accept a PayPal ID that is still pending verification, since payments can lag up to 3 hours.
- Sticky bar: the next step as the primary action, Delete in an overflow menu.
- Tap targets of 44px or more. Too small today: Share order 12px, Edit/Delete 28px, sheet text buttons about 25px.
- Profile "Lifetime stats" should show the buyer's real numbers (today they read 0). Fix the Notifications link that points to itself. Show Part # on the Products list.
- Camera fallback: say plainly that the camera is unavailable and make Upload the main button; add accessible names.

### Manager — phone
- Every Home count links to a list already filtered to it. Give the empty 5th tab slot to Inventory or a Queue. Sign off sell orders from the phone.

## 4. Design-system debt (suggested order)
1. A real `Button` with primary / secondary / danger variants. Delete `btn-primary`, `btn-ghost` and the six danger styles.
2. Shared `EmptyState`, `PageHeader`, `KpiCard` (base it on the chip-headed cards from Sell orders and Payments) and `FilterChips`.
3. A lint rule: no font size outside `var(--text-*)`, no hex fallbacks. Migrate the worst files first (DesktopInventoryEdit, DesktopSellOrders, DesktopPayments).
4. A table convention: a sticky first column, a scroll-edge shadow, and a priority for hiding columns below 1280.
5. Move the Tweaks cog into the user menu, so it stops covering content.
6. Distinct sidebar icons. Today `tag`, `analytics`, `chats` and `globe` are each reused.

## 5. What already works well (keep it)
- **Purchaser hand-off:** the In Transit checkpoint lists exactly what is missing, and the "Before you submit" checklist links to each fix.
- **Review mode:** scan-to-check, keyboard shortcuts, and a live commission panel.
- **Pack mode:** a focused screen with an undo toast.
- **Inventory ▸ Data:** a clear headline and honest "sold, not closed out" handling.
- **Market assist** at buy time (max buy and suggested sell, each with a Use button).
- **RMB Flow audit design:** void needs a reason, every change keeps a history, and nobody can sign off their own version.
- **The ignore-rule delete confirmation**, which says how many transactions return to the queue. It is the model for the other destructive actions.
- **The Reddit lead drawer:** stage stepper, next DM template, daily cap.
- **Consistent desktop page headers.** Nothing breaks at 1024. The Chinese UI on Settings and Payments is clean.
