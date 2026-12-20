---
id: RS-740
title: Upgrade dependencies with known security holes
type: chore
status: in-review
priority: P1
created: 2026-12-19
reporter: jinhu
branch: fix/deps-http-websocket
pr: 1419
version: 1.527.4
related: []
---

## Ask

> Fix vulnerable dependencies in JinhuW/recycle_servres_erp without changing behaviour
>
> Goal: review every dependency vulnerability in GitHub repository JinhuW/recycle_servres_erp and open tested pull requests that upgrade what is necessary, without changing how the system works.

## Context

On 2026-12-19 `pnpm audit` listed 63 advisories in the ERP lockfile (2
critical, 23 high, 31 moderate, 7 low) and 23 in the Reddit tracker's (1
critical, 2 high, 18 moderate, 2 low). Both criticals in the ERP are in build
and test tools. The weekly `dependency-audit` run had been red on `main` since
2026-12-07.

## Acceptance criteria

- [x] The HTTP and WebSocket packages the backend runs on have no advisory
      with a fix inside their current major version
- [x] The same for the mail packages
- [x] The same for the build and test tools
- [ ] The same for the Reddit tracker
- [x] No application code changes and no forced versions

## Out of scope

- `@hono/node-server` 2.x: what is left open in 1.x is in `serveStatic`, which
  the backend doesn't use.
- `unzipper` (listed with its reason in `pnpm-workspace.yaml`) and `glob`
  under `exceljs`, and `glob` and `minimatch` under
  `workbox-build`: no release of the parent accepts a fixed version.
- Packages that are only out of date.

## Notes

- Only the vulnerable lockfile entries move. `pnpm update` and
  `pnpm audit --fix=update` both re-resolve hundreds of unrelated packages.
- `ws` 8.23.2 and 8.23.4, `@hono/node-server` 1.19.20, `hono` up to 4.13.27
  and `nodemailer` 10.6.7 fix advisories their release notes publish but
  `pnpm audit` did not list yet.
