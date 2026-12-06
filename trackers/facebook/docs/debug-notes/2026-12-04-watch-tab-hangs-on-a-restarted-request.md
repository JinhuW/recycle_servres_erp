# A Watch tab spins forever on google.com: Playwright parks a restarted request

Seen 2026-12-04 on `homelab-6` (image `aimm-recycle:0.18.1`, Playwright 1.64.1,
CloakBrowser 155), parked on `SESSION_EXPIRED` after a failed operator re-login.
In the Watch view, `http://google.com` and an address-bar search for
`facebookcom` both spun forever. The proxy itself was healthy.

## What it is not

- **Not the proxy.** The same `isp.decodo.com` port and credentials, from
  inside the container, fetched google.com and facebook.com in 0.3 s.
- **Not the monitor.** The monitor registers no routes. While parked, its main
  thread just sleeps (`fleet_loop`, `time.sleep(fleet_parked_poll_s)`).
- **Not Chrome's network stack.** The network service opened no socket for
  the request. Every pipe and socket between Python, the Playwright driver and
  Chrome was empty.

## What it is

A context created with proxy credentials turns on Playwright's
protocol-level interception (`Fetch.enable` with `handleAuthRequests`). Every
request then pauses until the driver continues it. In
`CRNetworkManager._onRequestPaused`, a second `Fetch.requestPaused` for a
network request the driver already holds is continued only when a user route
left `_alreadyContinuedParams`. With protocol-only interception there is no
route, so the event goes into `_requestIdToRequestPausedEvent` and nothing
ever continues it. The tab then waits forever. After that, even a
`Page.navigate` on that tab never returns.

Chrome pauses one request twice when it restarts the request internally. The
driver's state showed `interception-job-1685.0` continued, then
`interception-job-1686.0` for the same `networkId` and URL, with no
`redirectedRequestId`. Google sets a long `Accept-CH` list, and Chrome
restarts a navigation to send client hints it learned mid-request (the
ACCEPT_CH frame or `Critical-CH`). Facebook's pages never set it, so the
worker's own Facebook navigations aren't affected. **This trigger is
inferred and not proven.** The parked second pause is observed.

## How it was seen

The worker had no CDP port (`--remote-debugging-pipe`), so the evidence came
from the driver:

1. `kill -USR1 <playwright node pid>` inside the container starts Node's
   inspector on `127.0.0.1:9229`.
2. A script run with the driver's own `node` (v24 has a global `WebSocket`)
   took a heap snapshot. It found the `CRNetworkManager` objects by class
   name, resolved them with `HeapProfiler.getObjectByHeapObjectId`, and read
   `_requestIdToRequestPausedEvent` and `_requestIdToRequest` with
   `Runtime.callFunctionOn`.
3. `require('inspector').close()` (through `process.mainModule.require`) shut
   the inspector again.

None of this restarts anything or logs Facebook in. py-spy (`pip install
py-spy` in a sidecar with `--pid container:<worker> --cap-add SYS_PTRACE`)
gave the Python stack.

## Reproduced without an account

`scripts/driver-restart-repro.py` runs inside the worker image with stock
Chromium, headless, and a Basic-auth proxy on localhost. On 0.18.1, through
the proxy, `https://www.google.com/` and `http://google.com/` timed out at
25 s while `https://example.com/` loaded in 0.1 s. Without the proxy all
three loaded. So it needs neither CloakBrowser nor the Decodo proxy.

## The fix

`deploy/patch-playwright-driver.py`, run in `Dockerfile.worker` (0.18.2),
adds one branch before the parking line. A second pause is continued when the
request is already tracked, the pause is not a redirect, no user route is
active, and the URL matches. Anything else keeps Playwright's own path. With
it, the same reproduction loaded google.com in 0.3 s. Redirects still loaded
(`http://google.com/` → `?gws_rd=ssl`, `http://github.com/` → https).

The patch is anchored to Playwright 1.64.1. A playwright bump in
`deploy/worker-constraints.txt` that moves the code fails the image build;
re-run the reproduction on the new driver before re-anchoring, since upstream
may have fixed it.

## What to do on an older image

In Watch, don't browse away from Facebook. Address-bar searches and
google.com can wedge the tab. Press Stop (X) to drop a stuck navigation, then
type the full `https://www.facebook.com/...` URL. Don't restart the container
to clear it: that is another Facebook login.
