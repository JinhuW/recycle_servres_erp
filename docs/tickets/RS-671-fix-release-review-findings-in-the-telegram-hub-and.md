---
id: RS-671
title: Fix release-review findings in the Telegram hub and eBay sales
type: bug
status: done
priority: P1
created: 2026-12-02
reporter: jinhu
branch: fix/release-review-findings
pr: 1313
version: 1.501.0
related: []
---

## Ask

> /code-review review the dev brancha and merge to master

Then, offered "(a) I fix findings 1–5 in feature PRs to `dev`, then release":

> a

## Context

The pre-release review of `dev` (v1.498.0) against `main` found five issues
worth fixing before the release went out. Three are in the Facebook chat ↔
Telegram hub that this release reworked, and two are in eBay sales and
listings, where they cost money and stock.

1. **A brief Telegram fault kills the session.** `connected()` in
   `lib/telegramUser.ts` used GramJS's `checkAuthorization()`. That call
   answers `false` for *any* error from `updates.GetState`, whether a 500, a
   -503 or a flood wait. The hub read the `false` as "not signed in", a
   terminal error, and recorded the session `dead` for good.
2. **The hub can hang on a stalled call.** GramJS, built with
   `connectionRetries: 5`, stops reconnecting and never settles the calls
   still waiting. `step()` awaited `connectUser()` and `held.ping()` with no
   deadline, so the session loop parked. That also blocked `reconcile()`, and
   with it every new setting.
3. **One eBay sale can become two sell orders.** `manualTwin` and the
   `GET /sales` duplicate hint only matched hand records with no order #.
   Mark sold requires one, so a mistyped order # never matched, and the
   sync's sale confirmed as a second sell order that took more stock from the
   lot.
4. **Changing the Telegram group loses replies.** The account-mode cursor
   (`user_last_message_id`) and each thread's topic columns belonged to the
   old group. The reply poll asked the new group for messages after the old
   cursor and got none back.
5. **A hand-linked listing keeps a dead offer id.** `prepareOfferTx` commits
   `ebay_offer_id` before publishing, and `markListedTx` keeps it. After a
   failed publish and a hand-posted item, the desk acted on the unpublished
   offer: price edits, End, and `recheckReleased`, which could end the listing
   and free its units.

## Acceptance criteria

- [ ] A GetState error other than an authorization one fails the connect as retryable; AUTH_KEY_UNREGISTERED and other 401s stay terminal.
- [ ] `connect()` answering false fails the connect.
- [ ] A connect, ping or disconnect that never settles fails after a deadline, and a connect that times out destroys its client.
- [ ] When the hub starts on a group other than the one its cursor belongs to, the account cursor goes to 0 and every thread's topic columns are cleared. The first run after deploy adopts the current group without resetting anything.
- [ ] A sale the sync detects, on a listing with a Confirmed, unlinked hand record of the same qty within the window, is flagged as a possible duplicate (on Sales to confirm and on confirm) even when the hand record carries a different order #.
- [ ] Dismissing as "same sale" merges into a hand record whose order # differs, takes eBay's number, and records the replaced one.
- [ ] Hand-linking a Queued listing that carries an offer id asks eBay. A published offer for that item is kept, a published offer for another item answers 409, and anything else, eBay unavailable included, clears the id and records it in the event.

## Out of scope

Review findings 6–15 and the 24 lower-impact ones, all listed in the review
ledger. The bot-mode `offset` after a bot-token change.

## Notes

Plan: `~/.claude/plans/transient-dreaming-island-of-37c4d54e-7f87-4aaf-9e3e-ca11e7099ef5.md`.
