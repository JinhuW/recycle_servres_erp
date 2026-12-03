---
id: RS-677
title: Limit how many accounts may ever use one exit IP, with a Facebook Settings tab
type: story
status: in-progress
priority: P2
created: 2026-12-03
reporter: Jinhu Wang
branch: JinhuW/fb-account-ip-usage
pr:
version: 1.503.0
related: [RS-556, RS-584]
---

## Ask

> Problem:
>
> Due to the limiting of facebook. It may block account if too many account is using on one ip.
>
> I hope you can create an machiasim to track the account on IP (not proxy) if an IP is used by account N(configure in  setting), it should prevent to be used until manager mark it as reusable or the ip get update for that proxy.
>
> It can be check or refresh during each health check.
>
> Goal
> Make the UI more friendly to check and operate this.
>
> for setting should blongs to each feature.
> for example the facebook one, then it should configure the seting in a dedictaed setting the facebook tab.

Added during the work, about the Proxies tab's legend (All · Up · Degraded · Down · Unchecked · Exhausted):

> when i hover to this status bar, it should let me know what means of these status:

## Context

Two per-IP rules existed before this ticket:

- **Exhausted** (RS-556) counts the accounts that *failed* on an IP.
- **Accounts per proxy** (RS-584) counts the accounts on an IP *at the same
  time*.

Neither counted how many different accounts have *ever* signed in from an IP,
and that count is what Facebook appears to react to. The settings that run
the fleet were also scattered across the app: the Rules dialog on Cities and
the engine card on the Fleet tab.

Decided with the owner: N defaults to 3, and every fleet setting moves to a
new Facebook ▸ Settings tab.

## Acceptance criteria

- [x] Every account that runs behind an exit IP is recorded against that IP:
      at claim, at Assign, and on every health round, including the IP a port
      held just before it rotated.
- [x] Once N accounts (a setting, default 3; 0 turns the rule off) have used
      the IP a port exits from, these refuse a new account with `ip_used_up`:
      Add to fleet, Change proxy, Unpark and Assign. A worker can't claim the
      slot either. An account the IP already counts keeps running and can
      claim again.
- [x] **Mark reusable** on an IP restarts its count. A port that rotates to a
      new IP is usable again without anyone acting.
- [x] A new Facebook ▸ IPs tab lists every exit IP with its accounts used
      (n / N), status, the ports on it now and its last reset. Each row unfolds
      into the accounts that used it, and offers Mark reusable.
- [x] The Proxies tab shows each row's IP count and an "IP used up" chip. Add
      to fleet and Change proxy disable a used-up port.
- [x] A new Facebook ▸ Settings tab holds every fleet setting in sections:
      proxies and IPs, searching, workers and history, and browser engine. The Cities
      Rules dialog keeps only per-item cadence, and the engine card links to
      the tab.
- [x] Hovering a legend filter on the Proxies and IPs tabs says what its
      state means.

## Out of scope

Stopping accounts already running on a used-up IP. Rotating the IP at the
vendor.

## Notes

Plan: `~/.claude/plans/structured-tumbling-wave-of-1eaa72bd-3fe4-44e4-9341-dd004fa94397.md`.
