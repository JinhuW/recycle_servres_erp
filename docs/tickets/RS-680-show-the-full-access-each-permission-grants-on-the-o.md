---
id: RS-680
title: Show the full access each permission grants on the OAuth consent screen
type: story
status: done
priority: P2
created: 2026-12-03
reporter: jinhu
branch: JinhuW/mcp-consent-labels
pr: 1334
version: 1.504.1
related: []
---

## Ask

> pls show the full access

(Sent with a screenshot of the consent screen Claude's connector opens:
"Allow Claude to access your account?", with five ticked permissions.)

## Context

The consent screen (`pages/Authorize.tsx`) showed one short label per scope
and the raw scope id. 1.504.0 (RS-679) widened `sellorder:read` to read every
sell order, but its label still said "Search sellable inventory". A manager
approving a connector couldn't see what each permission actually opened.

## Acceptance criteria

- [x] Each permission on the consent screen shows a full description of what
      it allows under its label, in English and Chinese.
- [x] `sellorder:read` is labelled "Read sell orders and sellable inventory",
      on the consent screen and in Settings ▸ Connectors.
- [x] The descriptions match what the MCP tools behind each scope do today.

## Out of scope

- Which scopes a connector gets, or the role ceiling: both are unchanged.
