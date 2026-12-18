# Access Control Release 1 (Roles and Tabs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A manager can create and edit roles as sets of tab accesses and give one member extra ones, and the API enforces them.

**Architecture:** A registry in `packages/shared` names every access. Roles, their sets and members' extras live in Postgres, and are read with the user on each request. One gate inside `authMiddleware` maps every API path to the accesses that allow it. It ships logging only; a manager turns refusing on from the Roles screen. `users.role` stays for rules not converted yet: only the built-in Manager role has `role = 'manager'`.

**Tech Stack:** Hono, postgres.js, Postgres 18, React + Vite, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-17-member-access-control-design.md`

## Global Constraints

- Branch off `origin/dev`, PR to `dev`. Never restart a Facebook worker or cause a Facebook login.
- Nobody's access changes on release day. The baseline from Task 1 must pass unchanged in both gate modes.
- "Nobody can give an access they do not hold." In this release only the built-in Manager manages access, so this holds by construction. Do not make `access.manage`, `settings.manage` or `fleet.control` grantable.
- New roles start with nothing. Built-in roles cannot be deleted. Manager's set is locked to every access.
- Extras only add. A custom role is stored with `users.role = 'purchaser'`, never `'manager'`.
- Code asks `can(user, key)`. No new `role === 'manager'` checks.
- All UI strings go through `useT()`, in `lib/i18n.tsx` and `lib/i18n.zh.ts`. Backend logs go through `lib/log.ts`.
- Never edit a deployed migration. Declare `ON DELETE` on every FK and index it.
- Run one backend test file with `cd apps/backend && npx vitest run tests/<file>`.

## Review Focus

1. **A role edited while its member has the app open**: their next call obeys the new set, and the page drops the tab instead of showing errors. (Tasks 5, 7)
2. **A rollback, or the old instance still draining, changes `users.role` alone**: `role_id` follows, so a demoted manager never comes back as Manager. (Task 2)
3. **A member whose role has no accesses**: they reach Home and their own Settings, with no error dialogs. (Task 7)
4. **A saved access key this build does not know** (a later release, then a rollback): ignored, never a crash or a grant. (Task 2)
5. **A manager previewing a small role**: they can always leave the preview, and their writes are still their own. (Task 6)

## Decisions made here

- **Accesses, with what each gives a non-Manager in this release.** `work` = the tab as purchasers (or the eBay operator) have it today. `view` = read only, costs included.

| Key | Gives | Starts with (besides Manager) |
| --- | --- | --- |
| `analysis.view` `actions.view` `orders.view` `clients.view` `leads_reddit.view` `market.view` `fleet.view` | work | purchaser |
| `ebay.view` | work | ebay |
| `leads_website.view` `leads_facebook.view` `inventory.view` `inventory_data.view` `sellorders.view` `aftersales.view` `transfers.view` `activity.view` `payments.view` `rmb.view` `tracker.view` `wechat.view` | view | none |
| `access.manage` `settings.manage` `fleet.control` | Manager only, not grantable | none |

- `orders.view` covers Purchase orders, Submit, Shipping, scans, and a member's own lots.
- `fleet.view` is the account rack purchasers see today. Workers, hosts, proxies and VNC are `fleet.control`.
- A restricted manager is a custom role, and the non-manager answers of Home, PO list and detail already carry no payment, sale or company figures. So only Activity needs server-side filtering in this release.
- Changing a member's role clears their extras; the screen says so before saving.
- The spec's `sellorders.signoff` and `rmb.holder` come with their areas (releases 2 and 3). Until then the duty stays with built-in Managers.

## File Structure

| File | Responsibility |
| --- | --- |
| `packages/shared/src/access.ts` (new) | Registry, types, built-in sets, parsing |
| `apps/backend/migrations/0305_access_roles.sql` (new; take the next free number) | Tables, backfill, role sync trigger |
| `apps/backend/src/lib/access.ts` (new) | `can`, `requireAccess`, user-access SQL |
| `apps/backend/src/lib/accessGate.ts` (new) | Path table, matching, mode, the gate |
| `apps/backend/src/services/roles.ts` (new) | Role, extras and history reads and writes |
| `apps/backend/src/routes/roles.ts` (new) | `/api/roles` |
| `apps/frontend/src/lib/access.ts` (new) | `useCan`, `useMayWork` |
| `apps/frontend/src/pages/desktop/settings/RolesPanel.tsx`, `MemberAccessTab.tsx`, `AccessGrid.tsx` (new) | Screens |

---

### Task 1: Ticket, baseline and registry

**Files:**
- Create: ticket via `scripts/ticket.sh`; `packages/shared/src/access.ts`; `apps/backend/tests/access-baseline.test.ts`; `apps/backend/tests/fixtures/access-baseline.json`
- Modify: `packages/shared/src/index.ts`
- Test: `apps/frontend/src/lib/access.test.ts` (shared helpers are tested there)

**Interfaces:**
- Produces:
```ts
export type AccessKey = /* union of the 23 keys above */;
export type BuiltInRoleId = 'manager' | 'purchaser' | 'ebay';
export type AccessDef = {
  key: AccessKey; labelKey: string; noteKey?: string;
  group: 'workspace' | 'oversight' | 'admin';
  gives: 'work' | 'view'; grantable: boolean; startsWith: readonly BuiltInRoleId[];
};
export const ACCESSES: readonly AccessDef[];           // sidebar order
export const ALL_ACCESS: readonly AccessKey[];
export const GRANTABLE_ACCESS: readonly AccessKey[];
export function builtInAccess(role: BuiltInRoleId): AccessKey[];
export function parseAccess(keys: readonly string[]): AccessKey[]; // registry order, unknown and duplicate dropped
```

- [ ] **Step 1: File the ticket.** `scripts/ticket.sh new "Access control: editable roles and per-member extras (release 1)" --type story --priority P2`. Copy the four quotes in the spec's *Intent* into `## Ask` verbatim, adding "yes, update the design and write the release 1 plan". Link the spec and this plan. Acceptance criteria: the spec's stage 1 and *Rollout*.

- [ ] **Step 2: Record today's behaviour before changing any.** Write `access-baseline.test.ts`: for each of `ALEX`, `MARCUS`, `EBAY`, and MARCUS with the eBay desk on, call every registered `GET` under `/api` (from `app.routes`, with `:param` replaced by `00000000-0000-0000-0000-000000000000`) and compare `"<GET path>": [manager, purchaser, purchaserEbay, ebay]` with the fixture, storing `'denied'` for 403 and `'reached'` otherwise. Skip `/api/public`, `/api/mcp`, `/api/auth`, any path containing `/push/`, `/api/fleet/worker`, `/api/ebay/oauth`, and `/api/coordinator` and `/api/tracker` calls that would leave the process (stub `fetch` to answer 502). `UPDATE_ACCESS_BASELINE=1` rewrites the fixture.

- [ ] **Step 3: Generate and check the fixture.** Run with `UPDATE_ACCESS_BASELINE=1`, then without. Expected: PASS. `/api/sell-orders` reads `["reached","denied","denied","denied"]`. Commit: `test(access): record what each role can reach today`.

- [ ] **Step 4: Write the failing registry test.**
```ts
it('gives the built-in roles what they have today', () => {
  expect(builtInAccess('manager')).toEqual([...ALL_ACCESS]);
  expect(builtInAccess('purchaser')).toEqual(parseAccess(['analysis.view', 'actions.view',
    'orders.view', 'clients.view', 'leads_reddit.view', 'market.view', 'fleet.view']));
  expect(builtInAccess('ebay')).toEqual(['ebay.view']);
});
it('never offers the admin accesses', () => {
  for (const k of ['access.manage', 'settings.manage', 'fleet.control']) expect(GRANTABLE_ACCESS).not.toContain(k);
  expect(GRANTABLE_ACCESS).toHaveLength(20);
});
it('drops unknown and repeated keys', () => {
  expect(parseAccess(['market.view', 'nope.view', 'market.view'])).toEqual(['market.view']);
});
```

- [ ] **Step 5: Implement the registry, run `pnpm --filter recycle-erp-frontend test`, expect PASS, commit** `feat(access): the list of accesses`.

---

### Task 2: Tables, and the access each request carries

**Files:**
- Create: `apps/backend/migrations/0305_access_roles.sql`, `apps/backend/src/lib/access.ts`, `apps/backend/tests/access-load.test.ts`
- Modify: `src/types.ts` (`User`), `src/auth.ts`, `src/mcp/bridge.ts`, `src/routes/auth.ts` (login), `src/lib/role.ts` (`mayUseEbayDesk`), `src/services/members.ts`, `docs/DATABASE.md`

**Interfaces:**
- Consumes: `parseAccess`, `ALL_ACCESS`.
- Produces:
```ts
// User gains:
roleId: string; roleName: string;
access: AccessKey[];       // what they hold
viewAccess: AccessKey[];   // what reads use; differs from access only in preview (Task 6)
// lib/access.ts
export function accessCols(sql: SqlLike): Fragment;       // role_id, role name, raw access[] for `users`
export function withAccess<T extends RawUser>(row: T): User; // role 'manager' → ALL_ACCESS, else parseAccess
export function can(user: User, key: AccessKey): boolean;      // access
export function canRead(user: User, key: AccessKey): boolean;  // viewAccess
export function requireAccess(...any: AccessKey[]): MiddlewareHandler; // GET/HEAD use canRead, others can; else 403 {error:'Forbidden'}
```

- [ ] **Step 1: Write the migration.**
  - `roles(id TEXT PK, name TEXT NOT NULL, built_in BOOLEAN NOT NULL DEFAULT FALSE, created_at, updated_at)`, unique index on `lower(name)`. Insert `manager`/Manager, `purchaser`/Purchaser, `ebay`/eBay operator.
  - `role_access(role_id → roles ON DELETE CASCADE, access TEXT, PK both)`. Insert the purchaser and ebay sets. Manager has no rows: its set is the registry.
  - `member_access(user_id → users ON DELETE CASCADE, access TEXT, granted_by → users ON DELETE SET NULL, granted_at, PK (user_id, access))`. Insert `ebay.view` for each user with `role = 'purchaser' AND ebay_access`. Index `granted_by`.
  - `access_events(id UUID PK, created_at, actor_id → users ON DELETE SET NULL, kind TEXT CHECK IN ('role_created','role_edited','role_deleted','member_role','member_extras','signed_out','mode'), role_id TEXT, role_name TEXT, user_id → users ON DELETE CASCADE, before TEXT[], after TEXT[])`. Index `(user_id, created_at)`, `(role_id, created_at)`, `actor_id`.
  - `users.role_id TEXT REFERENCES roles ON DELETE RESTRICT`, backfilled from `role`, then `NOT NULL`, indexed.
  - Trigger `users_role_sync BEFORE INSERT OR UPDATE OF role, role_id`:
```sql
IF TG_OP = 'INSERT' THEN
  IF NEW.role_id IS NULL THEN NEW.role_id := NEW.role; END IF;
ELSIF NEW.role IS DISTINCT FROM OLD.role AND NEW.role_id IS NOT DISTINCT FROM OLD.role_id THEN
  NEW.role_id := NEW.role;              -- an older build changed the role alone
END IF;
NEW.role := CASE WHEN NEW.role_id IN ('manager', 'ebay') THEN NEW.role_id ELSE 'purchaser' END;
```

- [ ] **Step 2: Write the failing tests.**
```ts
it('a role changed by an older build takes role_id with it', async () => {
  await sql`UPDATE users SET role = 'purchaser' WHERE email = ${SOFIA}`;
  expect(await roleIdOf(SOFIA)).toBe('purchaser');
});
it('a custom role is never a manager to the old checks', async () => {
  await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Accountant')`;
  await sql`UPDATE users SET role_id = 'r1' WHERE email = ${SOFIA}`;
  expect(await roleOf(SOFIA)).toBe('purchaser');
});
it('GET /api/me carries the role set plus extras, unknown keys dropped', async () => {
  // MARCUS with member_access rows ebay.view and 'future.thing'
  expect(me.user.access).toEqual(parseAccess([...builtInAccess('purchaser'), 'ebay.view']));
  expect(me.user.roleName).toBe('Purchaser');
});
it('login answers the same access as /api/me', /* toEqual on both */);
```

- [ ] **Step 3: Implement.** One query still: `accessCols` adds `ARRAY(SELECT access FROM role_access … UNION SELECT access FROM member_access …)`. `ebayAccess` stays in the payload for open tabs on the old bundle, derived from `ebay.view` on a purchaser-typed member. `requireEbayDesk` becomes `requireAccess('ebay.view')`. Member create/update writes the `ebay.view` extra and keeps `ebay_access` in step until the column is dropped a release later.

- [ ] **Step 4: Run** `npx vitest run tests/access-load.test.ts tests/access-baseline.test.ts tests/ebay-role-gate.test.ts tests/members.test.ts tests/members-patch-guards.test.ts`. Expected: PASS, fixture unchanged.

- [ ] **Step 5: Update `docs/DATABASE.md`** (four tables, `users.role_id`, *As of*). Leave the tables out of `mcp_reader_grants()`. Commit `feat(access): roles, their sets and member extras in the database`.

---

### Task 3: The gate, logging only

**Files:**
- Create: `apps/backend/src/lib/accessGate.ts`, `apps/backend/tests/access-gate.test.ts`
- Modify: `src/auth.ts` (call it; replace `ebayRoleMayCall` when enforcing), `src/metrics.ts`, `src/routes/workspace.ts`

**Interfaces:**
- Consumes: `User.access`, `User.viewAccess`.
- Produces:
```ts
export type GateRule = { path: string; methods?: 'read' | 'write'; any: readonly AccessKey[] | 'shared' };
export const GATE_RULES: readonly GateRule[];
export function ruleFor(method: string, path: string): GateRule | null; // whole segments, longest path wins, then method-specific
export function gateAllows(user: User, method: string, path: string): boolean; // no rule → false
export type GateMode = 'log' | 'enforce';
export function gateMode(sql: SqlLike): Promise<GateMode>;   // workspace_settings.access_gate, 'log' when absent, 30 s cache
export function forgetGateMode(): void;
```

- [ ] **Step 1: Write the rules.**

| Path (under `/api`) | Any of |
| --- | --- |
| `/me`, `/lookups`, `/notifications`, `/members/names`, `/client-errors`, `/client-timings`; read `/workspace`, `/warehouses` | shared |
| `/home` | every grantable key except `ebay.view`, plus `access.manage` |
| `/dashboard` | `analysis.view` |
| `/orders`, `/packages`, `/scan` | `orders.view` |
| `/market` | `market.view` |
| `/market/lookup`, `/market/chips`, `/market/parts`; read `/categories`, `/item-types`; write `/item-types` | `market.view`, `orders.view`, `inventory.view`, `sellorders.view` |
| `/inventory` | `inventory.view`, `orders.view` |
| `/inventory/data` | `inventory_data.view` |
| `/inventory/transfer-orders`, `/inventory/transfer` | `transfers.view` |
| `/catalog-link` | `inventory.view` |
| `/sell-orders` | `sellorders.view` |
| read `/customers` | `sellorders.view`, `inventory.view`, `settings.manage` |
| `/after-sales` | `aftersales.view` |
| `/after-sales/by-order` | `aftersales.view`, `orders.view` |
| `/ebay` | `ebay.view` |
| `/ebay/connection`, `/ebay/price-keys`, `/ebay/oauth`, `/ebay/sync` | `settings.manage` |
| `/suppliers` | `clients.view`, `orders.view` |
| `/actions` | `actions.view` |
| `/leads/reddit`, `/web-submissions`, `/fb-chat` | `leads_reddit.view`, `leads_website.view`, `leads_facebook.view` respectively |
| `/activity`, `/wechat-market`, `/tracker` | `activity.view`, `wechat.view`, `tracker.view` respectively |
| `/bank-transactions`, `/internal-transactions` | `payments.view` |
| `/accounting` | `rmb.view` |
| read `/workspace/fx-rates` | `sellorders.view`, `aftersales.view`, `inventory.view`, `rmb.view`, `settings.manage` |
| `/facebook-pool` | `fleet.view` |
| `/coordinator`, `/fleet` | `fleet.control` |
| write `/workspace`, `/warehouses`, `/customers`, `/categories`; `/ai` | `settings.manage` |
| `/members`, `/roles`, `/oauth/clients` | `access.manage` |

- [ ] **Step 2: Write the failing tests.**
```ts
it('every cookie route has a rule', () => {
  // app.routes under /api, minus the Task 1 skip list and bearer-only fleet host routes
  expect(unlisted).toEqual([]);
});
it('a prefix matches whole segments only', () => {
  expect(ruleFor('GET', '/api/orders-export')).toBeNull();
  expect(ruleFor('GET', '/api/inventory/data')!.any).toEqual(['inventory_data.view']);
});
it('logging mode refuses nobody and records the would-be refusal', /* MARCUS without orders.view: GET /api/orders 200, counter +1 */);
it('enforcing refuses reads and writes', /* same member: GET and POST /api/orders/draft both 403 */);
it.each(['log', 'enforce'])('the recorded baseline holds in %s mode', /* rerun the Task 1 comparison */);
it('the settings route cannot set the mode', /* PATCH /api/workspace {access_gate:'enforce'} → 400 */);
```

- [ ] **Step 3: Implement.** `authMiddleware` calls the gate after `c.set('user')`, on both the cookie and the bridge path. In `log` mode keep `ebayRoleMayCall`, then `log.warn('access gate would refuse', { rule, method, roleId })` (the rule's path, never the URL) and count `access_gate_refusals_total{mode}`. In `enforce` answer `403 {error:'Forbidden'}` and skip `ebayRoleMayCall`. Add `access_gate: () => false` to `KNOWN_SETTINGS`.

- [ ] **Step 4: Run** the gate, baseline, `ebay-role-gate`, `vnc-bridge` and `mcp-scope-containment` tests. Expected: PASS. Commit `feat(access): one gate over every signed-in API call, logging only`.

---

### Task 4: Let a granted tab be read, and stop new role checks

**Files:**
- Modify: the route files below
- Create: `apps/backend/tests/access-view-grants.test.ts`, `apps/backend/tests/role-check-ratchet.test.ts`, `apps/backend/tests/fixtures/role-checks.json`

**Interfaces:**
- Consumes: `requireAccess`, `canRead`.

- [ ] **Step 1: Write the failing grant test.** A custom role holding one key, gate enforcing, for each row below: the listed reads are not 403, the listed write is 403, and every other manager-only path in the table is 403.

| Key | Reads that open | Still refused |
| --- | --- | --- |
| `sellorders.view` | `GET /sell-orders`, `/stats`, `/export`, `/:id`, `/:id/pack…`, `GET /customers`, `GET /workspace/fx-rates` | `POST /sell-orders`, sign-off, status |
| `aftersales.view` | `GET /after-sales…` | `POST /after-sales` |
| `inventory.view` | `GET /inventory…`, `POST /inventory/rows`, all lots, with cost | `PATCH` another's lot, `POST …/found` |
| `inventory_data.view` | `GET /inventory/data` | |
| `transfers.view` | `GET /inventory/transfer-orders` | receive, `DELETE` |
| `payments.view` | `GET /bank-transactions…`, `/internal-transactions…` | sync, link, rules |
| `rmb.view` | `GET /accounting…` | `POST /accounting/entries`, review |
| `leads_website.view` | `GET /web-submissions…` | `PATCH` |
| `leads_facebook.view` | `GET /fb-chat/{accounts,media,summary,threads}` | `/config`, `/devices`, `/telegram…` (reads too), replies |
| `activity.view` | `GET /activity` | |
| `tracker.view` | `GET /tracker/{workers,rules,subreddits,matches,stats,prompt-stats,analytics,seen}` | `/secrets…`, `/llm-keys`, `/settings/…`, all writes |
| `wechat.view` | `GET /wechat-market…` | run-now, settings write |

  Also: `expect(poolWriteAsCustomRole.status).toBe(403)` and a `GET /coordinator/workers` 403 for a role with `fleet.view`.

- [ ] **Step 2: Convert.** In those files, a read's `requireManager` or inline check becomes `requireAccess('<key>')`; writes keep theirs. A router-wide `.use('*', requireManager)` becomes the read key for GET and `requireManager` for the rest. In `inventory.ts`, `isManager` becomes `canRead(u, 'inventory.view')` on reads for scope and cost, and stays the role on writes. `POST /inventory/rows` counts as a read: gate it inline with `canRead`.

- [ ] **Step 3: Filter Activity.** Test: with `activity.view` and `sellorders.view` only, rows and pill counts have area `so` only, and `?area=acct` answers 403. Area → key: `po` `orders.view`, `so` `sellorders.view`, `inv` `inventory.view`, `price` `market.view`, `acct` `rmb.view`, `ebay` `ebay.view`.

- [ ] **Step 4: Add the ratchet.** `role-check-ratchet.test.ts` counts, per file under `src/`, matches of `/\brole\s*[!=]==?\s*'manager'|requireManager\b|managerOnly\b/g` and compares with `fixtures/role-checks.json`. More than recorded fails with "ask can(user, key) instead"; fewer fails with "lower the recorded count".

- [ ] **Step 5: Run the whole backend suite** (`pnpm --filter recycle-erp-backend test`). Expected: PASS, baseline unchanged. Commit `feat(access): a granted tab can be read by any role`.

---

### Task 5: Managing roles, extras, sessions and connectors

**Files:**
- Create: `src/services/roles.ts`, `src/routes/roles.ts`, `tests/roles.test.ts`
- Modify: `src/index.ts`, `src/routes/members.ts`, `src/services/members.ts`, `src/oauth/tokens.ts`, `src/oauth/server.ts`, `src/mcp/server.ts`, `src/routes/me.ts`

**Interfaces:**
- Produces (all `access.manage`):
```
GET    /api/roles                → { mode, roles: [{ id, name, builtIn, locked, access, members: [{id,name}] }] }
POST   /api/roles                { name, access } → 201 { id }
PATCH  /api/roles/:id            { name?, access? }
DELETE /api/roles/:id
PUT    /api/roles/mode           { mode }
GET    /api/roles/:id/history    → { items: AccessEvent[] }
GET    /api/members/:id/access   → { roleId, roleAccess, extras: [{ access, grantedBy, grantedAt }], history }
PUT    /api/members/:id/access   { extras }
POST   /api/members/:id/sign-out → { sessionsEnded }
PATCH  /api/members/:id          also accepts { roleId }; { role } and { ebayAccess } keep working
```
```ts
export function restrictScopes(scopes: string[], who: { role?: string; access: readonly AccessKey[] }): string[];
```

- [ ] **Step 1: Write the failing tests.**
  - Purchaser on any `/api/roles` route → 403.
  - Create "Accountant" with `['payments.view']` → 201; same name in another case → 409; name empty or over 40 characters → 400; unknown or non-grantable key → 400 and nothing saved.
  - Editing Manager's set → 400. Deleting a built-in → 400. Deleting a role in use → 409 naming its members.
  - Editing a role's set changes a member's very next `GET`, with no new sign-in.
  - Extras already in the role are dropped on save. Extras on a Manager → 400. Moving a member to another role clears their extras.
  - Moving the last active Manager to a custom role → 400, and two managers moved at once leave one.
  - In `log` mode, creating or assigning a custom role, changing a built-in set, and extras other than `ebay.view` → 409 `{ error, code: 'gate_not_enforced' }`.
  - `PUT mode 'log'` → 409 while a custom role is assigned, an extra other than `ebay.view` exists, or a built-in set differs from its default.
  - Sign-out: the member's next call is 401, their connector refresh fails, `active` is unchanged, and the password still signs in.
  - Each write leaves one `access_events` row with actor, before and after; a refused write leaves none.
  - `restrictScopes`: Manager keeps all; anyone else keeps `market:read` only with `market.view`; nothing otherwise.
  - Taking `market.view` from a role ends its members' connector tokens; adding an access does not.
  - A custom role cannot list or create OAuth clients.

- [ ] **Step 2: Implement.** Each write runs in `sql.begin` and takes the existing `members:active-managers` advisory lock first; read the mode inside the transaction. When a change removes an access, call `revokeUserOAuthTokens` and bump `credential_version` for each affected member, as a demotion does; a cookie session refreshes past the bump. Sign-out calls `revokeUserRefreshTokens` and `revokeUserOAuthTokens`, and bumps it too. Replace every `restrictScopesToRole` call; `/oauth/authorize` and the code exchange load the live set rather than trusting the JWT's role.

- [ ] **Step 3: Run** `roles`, `members*`, `oauth-*`, `mcp-scope-containment`, `access-baseline`. Expected: PASS. Commit `feat(access): manage roles, extras and sessions over the API`.

---

### Task 6: Preview as any role

**Files:**
- Modify: `src/preferences.ts`, `src/auth.ts`, `src/lib/access.ts`, `src/lib/role.ts`, `src/mcp/bridge.ts`, the Task 2 migration (rewrite saved values); frontend `lib/tweaks.tsx`, `lib/preferences.tsx`, `lib/auth.tsx`, `pages/RolePicker.tsx`, `pages/Profile.tsx`, `components/RolePreviewBanner.tsx`
- Test: extend `tests/dashboard-role-preview.test.ts`, `tests/orders-role-preview.test.ts`; create `tests/access-preview.test.ts`

**Interfaces:**
- Produces: preference `'tweaks.previewRole'` (role id; unset = off). `User.preview: { id, name } | null`. `effectiveRole(user)` answers `'ebay'` when previewing the eBay role, `'purchaser'` for any other previewed role, else `user.role`.

- [ ] **Step 1: Write the failing tests.**
  - ALEX previewing "Accountant" (`payments.view`), enforcing: `GET /api/bank-transactions` 200, `GET /api/sell-orders` 403, `GET /api/me` 200 with `access` still complete and `viewAccess` `['payments.view']`.
  - Writes while previewing use the manager's own access: `POST /api/roles` 201.
  - Clearing the preference works from inside the smallest preview.
  - A purchaser who sets the preference is unaffected.
  - A deleted previewed role means no preview. An MCP bridge read ignores preview.
- [ ] **Step 2: Implement.** Migrate `tweaks.rolePreview = 'as_purchaser'` to `previewRole: 'purchaser'`; keep accepting the old key for one release and ignore it. The picker lists Manager ("full access") and every other role, and the banner names the previewed role. The client re-reads `/api/me` after a change.
- [ ] **Step 3: Run the three preview tests and `pnpm --filter recycle-erp-frontend test`.** Expected: PASS. Commit `feat(access): preview the app as any role`.

---

### Task 7: Navigation in both shells follows access

**Files:**
- Create: `apps/frontend/src/lib/access.ts`
- Modify: `lib/types.ts`, `lib/desktopNav.ts`, `lib/desktopNav.test.ts`, `components/Sidebar.tsx`, `DesktopApp.tsx`, `MobileApp.tsx`, `components/PhTabBar.tsx`, `pages/Home.tsx`, `pages/desktop/DesktopHome.tsx`, `pages/desktop/DesktopSettings.tsx`, `lib/api.ts`, `lib/onboarding.ts`

**Interfaces:**
- Produces:
```ts
export function useCan(): (key: AccessKey) => boolean;      // the effective user's viewAccess
export function useMayWork(key: AccessKey): boolean;        // role 'manager', or held and the registry says 'work'
// desktopNav: NavLeaf.roles becomes
access: AccessKey | null;                                   // null = everyone
shownNav(held: readonly AccessKey[], view): ShownGroup[];
mayOpen(held, view): boolean;
desktopViewFor(held, view): DesktopViewId;                  // Home; 'ebay' when ebay.view is all they hold
```

- [ ] **Step 1: Rewrite `desktopNav.test.ts`** against `builtInAccess(...)`, keeping every existing expectation, and add: a role with `payments.view` alone sees Home, Payments and Settings; `[]` sees Home and Settings; `['ebay.view']` sees only eBay; `internaltx` needs `payments.view`; `shipping` needs `orders.view`; a parent with no visible child is absent.
- [ ] **Step 2: Implement.** Replace role tests that choose a *page or section* with `useCan`. Sidebar counts fetch only for tabs held. Home rows and phone links to a tab not held are absent; a member without `orders.view` sees Home without the PO lists, and the phone's capture button is gone. Settings sections other than Account and Connectors stay behind `settings.manage`, Members behind `access.manage`.
- [ ] **Step 3: React to a change mid-session.** In `lib/api.ts`, a 403 re-reads `/api/me` at most once every 10 seconds; when `access` changed, the nav updates and `desktopViewFor` moves them off a page they lost. Unit test: three 403s in a row make one `/api/me` call.
- [ ] **Step 4: Run frontend tests and `pnpm typecheck`.** Expected: PASS. Commit `feat(access): sidebar, phone bar and Home follow access`.

---

### Task 8: View-only pages

**Files:**
- Create: `apps/frontend/src/components/ViewOnlyNote.tsx`
- Modify: `DesktopSellOrders`, `DesktopAfterSales`, `DesktopTransfers`, `DesktopInventory`, `DesktopPayments`, `DesktopInternalTxns`, `DesktopAccounting`, `pages/Accounting.tsx`, `pages/Inventory.tsx`, `DesktopWebSubmissions`, `leads/fbchat/FbChatsPage`, `DesktopTracker`, `DesktopWechat`, and the dialogs they open

**Interfaces:**
- Consumes: `useMayWork`, `useCan`.
- Produces: `<ViewOnlyNote access={key} />`, one line under the page title: "View only. Ask a manager to make changes."

- [ ] **Step 1:** On each page, when `useMayWork(key)` is false: show the note; leave out every control that writes (new, edit, delete, status, sign-off, link, sync, run now, reply, bulk actions, drag); open records read-only; keep filters, search, paging and export. Do not call reads that stay with managers (Facebook chat config, tracker settings and keys).
- [ ] **Step 2:** A block that shows another tab's data renders only with that tab: payment blocks need `payments.view`, RMB blocks `rmb.view`, the after-sales block `aftersales.view`, links to a sell order `sellorders.view`.
- [ ] **Step 3: Drive it** with the `verify` skill. Create a role per page group, sign in as a member of it, and open every page and one record on each. Expected: no error dialog, no 403 in the network log, and no control that writes. Repeat Payments and Inventory at 390 px wide. Never drive a Facebook fleet page against a live coordinator.
- [ ] **Step 4:** Commit `feat(access): pages a role can only view`.

---

### Task 9: The Roles and Access screens

**Files:**
- Create: `pages/desktop/settings/RolesPanel.tsx`, `MemberAccessTab.tsx`, `AccessGrid.tsx`, `AccessGrid.test.tsx`
- Modify: `DesktopSettings.tsx`, `settings/MembersPanel.tsx`, `settings/_shared.tsx`, `lib/roles.ts`, both i18n files

**Interfaces:**
- Consumes: Task 5's API, `ACCESSES`.
- Produces: `<AccessGrid held={AccessKey[]} fixed={AccessKey[]} onChange readOnly />`: switches in sidebar groups. `fixed` ones are on and locked, labelled "From role".

- [ ] **Step 1: Test `AccessGrid`**: lists the 20 grantable accesses and no admin one; a `fixed` switch cannot be turned off; each shows "Can work" or "View only" from `gives`, and view-only tabs with money (`sellorders`, `inventory`, `inventory_data`, `transfers`, `payments`, `rmb`, `activity`, `aftersales`) show "Shows costs and prices".
- [ ] **Step 2: Build Settings ▸ Roles** as sketched in the spec, with one column of switches (Work and Decide columns come with their areas). Manager shows everything on and locked, with "Only Manager can change members, roles and settings". Saving asks for confirmation, naming the members affected and what they gain or lose. Below: the role's history.
- [ ] **Step 3: Add the mode banner.** In `log` mode: "Access limits are being tested. Nothing is refused yet." and **Turn on access limits**, behind a confirm dialog. Creating and editing are disabled until then.
- [ ] **Step 4: Members.** The role picker lists every role. The Access tab shows the role's set as `fixed`, extras as switches, and history; the eBay toggle moves here. Changing the role warns that extras are cleared. The list marks a member with extras "+N extra". Security gains **Sign out everywhere**, with a confirm dialog saying their password still works.
- [ ] **Step 5:** Run frontend tests (i18n parity included) and `pnpm typecheck`, then `verify`: create Accountant, give it Payments, assign it, sign in as them, add an extra, see it appear, sign them out. Commit `feat(access): Roles screen and member access`.

---

### Task 10: Ship, watch, turn on

- [ ] **Step 1:** `docs/FEATURES.md`: roles, extras, preview, sign out everywhere, the file-link limit. `apps/backend/AGENTS.md` *Auth*: "A new route needs a rule in `lib/accessGate.ts`; ask `can(user, key)`, not the role", and correct the `restrictScopesToRole` and eBay-role paragraphs. `apps/frontend/AGENTS.md`: `useCan` and `useMayWork`. Root `AGENTS.md`: nothing.
- [ ] **Step 2:** Bump the root version (minor), add its `CHANGELOG.md` section, and close the ticket per `ticket-workflow`. Run every suite, `pnpm typecheck` and `pnpm build`. Open the PR to `dev`.
- [ ] **Step 3:** After release, read the production log for `access gate would refuse` daily for seven days. Each hit is a missing rule: fix it in `GATE_RULES` and ship. The week restarts only for a rule that would have refused a built-in role.
- [ ] **Step 4:** When seven days are clean, tell the owner. **The owner presses "Turn on access limits"**, not the agent.
- [ ] **Step 5:** Next release: drop `users.ebay_access`, the `ebayAccess` payload field and the `tweaks.rolePreview` key.
