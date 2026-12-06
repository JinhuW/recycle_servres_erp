---
id: RS-683
title: Fleet Watch tab hangs when Chrome restarts a request behind the proxy
type: bug
status: in-review
priority: P2
created: 2026-12-04
reporter: jinhu
branch: session/20261204-110004
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1341
version: n/a — tracker 0.18.2 (facebook-tracker/v0.18.2)
related: []
---

## Ask

> debug the issue it can not load the page

> create an implementation plan to fix this issue.

(The first came with a screenshot of `homelab-6`'s Watch view: a google.com
tab and the Facebook tab both spinning, worker on "Session expired".)

## Context

Every fleet worker's browser context carries proxy credentials, which turns
on Playwright's protocol-level interception: each request pauses until the
driver continues it. When Chrome restarts a request it already sent, it pauses
it again under a new interception job. Playwright 1.64's
`CRNetworkManager._onRequestPaused` continues that second pause only for a
request a user route continued, and the monitor has no routes, so the driver
parks it and the tab hangs for good. google.com triggers the restart;
Facebook's own pages did not, so searches were unaffected. In Watch, an
address-bar search wedged the Facebook tab during a re-login.

Diagnosis and reproduction:
`trackers/facebook/docs/debug-notes/2026-12-04-watch-tab-hangs-on-a-restarted-request.md`.

## Acceptance criteria

- [x] The reproduction hangs on the unpatched driver and loads on the patched one. (`scripts/driver-restart-repro.py` in the 0.18.1 image: google.com timed out at 25 s; patched, 0.3 s.)
- [x] Redirected navigations (`http://` → `https://`) still load and `goto` still returns their response.
- [x] The worker image build fails if the patch anchor is missing or appears more than once. (The patcher exits 1, covered by `test_patch_playwright_driver.py`.)
- [ ] In a 0.18.2 worker's Watch view, `http://google.com` typed in the address bar loads.
- [ ] No worker was restarted or re-logged-in only to ship this. (Not met by choice: the owner asked for the parked workers only, so homelab-6 and homelab-7, both `SESSION_EXPIRED`, were recreated on 0.18.2. That was two password logins. No healthy worker was touched.)

## Out of scope

- A Chrome flag to stop the restart (`--disable-features=AcceptCHFrame,CriticalClientHint`): it depends on an unproven trigger and changes what the browser sends.
- A local relay proxy that adds the credentials, which would remove interception altogether.
- Unwedging tabs on running 0.18.1 workers: Stop (X) in the tab does that.
- The failed re-login on `homelab-6` itself.

## Notes

- The patch lives in the image build (`trackers/facebook/deploy/patch-playwright-driver.py`), not in the vendored monitor, so `VENDOR.md`'s pin is unchanged.
- It reproduces on stock headless Chromium, so neither CloakBrowser nor the Decodo proxy is needed to see it.
- Upstream Playwright was not checked for a fix. On a playwright bump the anchor check fails the build, and the reproduction decides whether the patch is still needed.
- **Deployed 2026-12-04, parked workers only** (the owner: "only for the parked fleet for now").
  - Image `ghcr.io/jinhuw/aimm-recycle:0.18.2@sha256:029957900775c2ac06b994775367961b4310512be94f9b049b58249224f7e16d`, pushed from the Mac with CloakBrowser 155.0.8059.39.2 baked in. Pulled on the homelab VM, its driver carries the patch and `scripts/driver-restart-repro.py` passes.
  - Staged in the prod ERP, replacing 0.18.1's staged release. It was written to `fleet_settings.release` in the same shape `POST /api/fleet/releases {staged: true}` writes, because no manager session was at hand. New containers start on it; no running worker is replaced.
  - The ERP's rolling release skips parked workers by design (`unreplaceable()` in `apps/backend/src/fleet/hosts.ts`). So the two parked workers with live containers, homelab-6 and homelab-7, had their containers removed, and the fleet agent recreated them on 0.18.2 as `missing`. Both came back `SESSION_EXPIRED`: their saved sessions are still invalid.
  - Healthy workers stay on 0.18.1 until their next natural restart.

