---
id: RS-723
title: "Access control: editable roles and per-member extras (release 1)"
type: story
status: done
priority: P2
created: 2026-12-17
reporter: jinhu
branch: JinhuW/leviathan
pr:
version: 1.522.0
related: []
---

## Ask

> help me design an find grand access control for each users. It can be limited
> to the tab level. or you can choose a better approach

> Let we start with A. But for long term. for long term features access can be
> editable from member control.

> pls also limit in the api level

> There is a set of access, which is manager only which is purchaser only, or
> which is account only. I can manager which role has which type of access.
> Role is only a set of access group. But we can add more access on it.

> yes, update the design and write the release 1 plan

> Once done. Pls create an detailed documentation for QA  to test this new access control. at the meanwhlie. It should also create an doc for the feature description. QA can read this doc to operate in the browser. Pls also define the test users to help it test.

> Once done. Pls use playwire to verfy in the browser

> Pls run playwright test for each milestone.

## Context

Roles are fixed today (manager, purchaser, eBay operator) and checked in many
places by `role === 'manager'`. The owner wants roles as editable sets of
accesses, plus extras per member, enforced in the API and not only in the
pages. Release 1 covers the tabs, with a gate that first only logs. The
baseline test added first records what each role reaches today, so nobody's
access changes on release day.

## Acceptance criteria

- [x] A registry in `packages/shared` names every access, with the built-in sets.
- [x] A manager can create and edit roles as sets of tab accesses, and give one member extra accesses.
- [x] The API enforces each access; the gate ships logging only, and a manager turns refusing on from the Roles screen.
- [x] A new role starts with nothing; built-in roles cannot be deleted; Manager's set is locked to every access.
- [x] Preview as any role replaces preview as purchaser; "Sign out everywhere" is on the Security tab.
- [x] The role-reach baseline passes unchanged with the gate logging and with it refusing.
- [x] Custom roles and extras that widen access cannot be saved until refusing is on.

## Out of scope

Sell orders and After-sales editing, Payments and RMB Flow, Inventory and
Transfers costs, and removal of the old role checks (releases 2 to 5). A switch
per API call. Several roles per member or per-member removals.

## Notes

- Spec: `docs/superpowers/specs/2026-12-17-member-access-control-design.md`
- Plan: `docs/superpowers/plans/2026-12-17-access-control-release-1.md`
- Feature description: `docs/access-control.md`; QA guide: `docs/qa/access-control-release-1.md`.
- Earlier commits on the branch cite this ticket as RS-722; it was renumbered to RS-723 when dev's market eBay price ticket took RS-722 first.
