---
id: RS-630
title: Reddit: a refused or out-of-credit AI key must not burn posts
type: bug
status: done
priority: P1
created: 2026-11-29
reporter: jinhu
branch: fix/reddit-ai-key-defer
pr: 1293
version: 1.493.0
related: []
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

The review of 2026-11-29 (`docs/review-2026-11-29/`, plan
`plans/WP2-WP8-reddit-tracker.md`, section A) found that the Reddit tracker
treats a refused or out-of-credit provider key like a fault of each post: every
post counted five attempts and was parked `failed` about 7.5 minutes after it
arrived. On 2026-11-24 a dead `OPENROUTER_API_KEY` that the api imported at
boot was the fleet's key for 20 hours. Findings RT-1 (P1), RT-2, RT-3 and AI-1.

Two PRs: A1 (tracker) and A2 (ERP).

## Acceptance criteria

- [ ] A1: while a provider answers "key refused" or "out of credit", no post counts an attempt or reaches `failed`; ops gets one error line per 15 minutes; a replaced key is used within about 2 minutes.
- [ ] A1: only the api imports `*_API_KEY` env vars, after checking each with its provider; a refused key is never imported.
- [ ] A1: every provider call carries an output cap (`llm_max_tokens`, default 4096), and the watch pages when OpenRouter refuses the key or the balance is under `llm_credit_alert_usd`.
- [ ] A1: the tracker's `DELETE /api/llm-keys/:provider` answers 409 while the live or candidate model runs on that provider.
- [x] A2: Settings ▸ AI models refuses to remove a key the Reddit tracker's live or candidate model runs on, and Monitors ▸ Reddit ▸ Evaluate edits the two new settings.

## Out of scope

Removing the stale `*_API_KEY` variables from Railway (the owner's step).

## Notes

Plan: `docs/review-2026-11-29/plans/WP2-WP8-reddit-tracker.md`. A1 (tracker) is #1290; A2 (ERP) is #1293, v1.493.0.
