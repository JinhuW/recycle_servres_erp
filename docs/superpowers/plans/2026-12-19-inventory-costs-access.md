# Inventory Costs Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A role can hold Inventory › Stock without costs and prices, and can create and receive transfers.

**Architecture:** One new access key with a parent, enforced where stock reads are answered. `transfers.view` opens two writes. The pages follow what is held.

**Tech Stack:** Hono, Postgres, React, vitest.

**Spec:** docs/superpowers/specs/2026-12-19-inventory-costs-access-design.md

## Global Constraints

- The API omits the keys (`unit_cost`, `sell_price`, `unit_cost_min/max/avg`); never `null`.
- Purchasers' reads of their own lots do not change.
- Both i18n files get every new string. No new `role === 'manager'` checks.
- Version 1.529.0 with CHANGELOG, FEATURES, access-control.md and DATABASE.md.

## Review Focus

- Sorting products by `cost` or `sell` without the key: same order as unsorted.
- The key held without Stock (extra left behind by a role edit): shows nothing.
- A transfer refusal for someone without Sell orders: no sell order ids.
- `POST /api/market/lookup` with Stock alone: 403.
- Export: no money columns, headers included.

### Task 1: The key and its parent

**Files:** `packages/shared/src/access.ts`, `apps/backend/src/lib/access.ts`, `apps/backend/src/services/roles.ts`, `apps/backend/migrations/0307_inventory_costs_access.sql`; tests `apps/frontend/src/lib/access.test.ts`, `apps/backend/tests/roles.test.ts`

**Interfaces:** Produces `AccessDef.needs?: AccessKey` and `withoutOrphans(keys: readonly AccessKey[]): AccessKey[]`.

- [x] Tests: 21 grantable, 24 in all; `withoutOrphans(['inventory_costs.view'])` is `[]`; creating a role with the orphan stores `[]`; an extra of it is kept when the role gives Stock and not otherwise
- [x] Implement, run, commit

### Task 2: Stock reads without money

**Files:** `apps/backend/src/routes/inventory.ts`, `routes/activity.ts`, `lib/eventDetail.ts`, `lib/accessGate.ts`; test `apps/backend/tests/inventory-costs-access.test.ts`

**Interfaces:** Produces `stockEventsFrag(sql, u)` in `lib/eventDetail.ts`.

- [x] Tests: each surface in the spec with and without the key, plus the Review Focus lines on sort, lookup and export
- [x] Implement, run, commit

### Task 3: Transfers can be worked

**Files:** `apps/backend/src/routes/inventory.ts`, `tests/fixtures/role-checks.json`; tests in the same new file and `access-view-grants.test.ts`

- [x] Tests: Stock + Transfers creates and receives; Transfers alone gets 403 on create and can receive; reopen and discard 403; the refusal hides sell order ids
- [x] Implement, run, commit

### Task 4: The pages

**Files:** `settings/AccessGrid.tsx`, `DesktopInventory.tsx`, `DesktopInventoryEdit.tsx`, `DesktopActivityDrawer.tsx`, `DesktopTransfers.tsx`, `DesktopInventoryTransfer.tsx`, `lib/access.ts`, both i18n files, `styles/desktop.css`; tests `AccessGrid.test.tsx`, `viewOnly.test.tsx`

- [x] Tests: the switch sits under Stock and is locked while Stock is off; turning Stock off turns it off; no `$` on the stock pages without the key; Transfer and Confirm received shown, Re-open and Discard not
- [x] Implement, run, commit

### Task 5: Docs, browser check, release

- [x] Drive it in the browser as the Warehouse test user, then docs, version, PR
