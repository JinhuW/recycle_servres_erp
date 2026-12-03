---
id: RS-678
title: Tie IP usage to the proxy row; fewer proxy states; a Rotate IP label
type: story
status: in-progress
priority: P2
created: 2026-12-03
reporter: Jinhu Wang
branch: JinhuW/ip-usage-on-proxies
pr:
version: 1.503.1
related: [RS-677]
---

## Ask

> i dislike the ip setting:
> [screenshot: the tab bar, Proxies 8 · IPs 24 · Settings, and the Proxies legend]
>
> I think the ip should tie to the proxy.
>
>
> There are too many sttaus. pls reduce to meanful stays.
>
> Add a new lable for me rotate the up in the paform.

Answers to follow-up questions:

> [Tie IP] Show it on the proxy row (Recommended)
>
> [Statuses] Rotate is for proxy.
>
> [Release] Hold it, ship together (Recommended)

## Context

RS-677 put the per-IP account limit on its own IPs tab, beside Proxies. The
owner reads an IP as part of the proxy that exits from it, so the tab split one
thing across two places. Its count chip (24) also read as alarming. Meanwhile
the Proxies legend had grown to seven filters, and two of them, Exhausted and
IP used up, both meant the same thing to the person acting on them: rotate the
IP in Decodo.

The rule itself is unchanged: it still counts per exit IP.

## Acceptance criteria

- [x] There is no IPs tab; `#/fleet/ips` lands on Proxies.
- [x] Each proxy row says how many accounts have used its IP (n of N), and
      unfolds into those accounts with Mark reusable.
- [x] The Proxies legend has only All, Working and Down, each explained on
      hover.
- [x] A proxy whose IP is exhausted or used up carries one **Rotate IP**
      label, whose hover says why. Those rows sort first, and the tab bar
      counts them.

## Out of scope

Rotating the IP from the ERP: Decodo has no API for it here.
