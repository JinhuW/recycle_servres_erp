#!/usr/bin/env python3
"""Patch the bundled Playwright driver so a restarted request is not parked.

A context with proxy credentials turns on protocol-level interception: every
request pauses (`Fetch.requestPaused`) until the driver continues it. When
Chrome restarts a request it already sent (google.com does this), it pauses
the same network request a second time. Playwright 1.64 continues that second
pause only when a user route left `_alreadyContinuedParams`; the monitor uses
no routes, so the driver stores the pause and never answers it, and the tab
hangs. This continues it instead when the pause is plainly a restart: the
request is already tracked, the pause is not a redirect, no user route is
active, and the URL is the one already tracked.

Run at image build, after `pip install playwright`. Exits non-zero unless the
anchor occurs exactly once, so a Playwright that moved the code fails the
build rather than a worker. Running it twice is a no-op.

Usage: patch-playwright-driver.py [path/to/coreBundle.js]
"""

import os
import subprocess
import sys

MARKER = "/* rs-patch:restarted-request */"

ANCHOR = """\
          this._requestIdToRequestPausedEvent.set(requestId, { sessionInfo, event });
"""

PATCH = (
    f"""\
          if (existingRequest && !event.redirectedRequestId && !this._userRequestInterceptionEnabled && existingRequest.request.url().split("#")[0] === event.request.url) {{ {MARKER}
            sessionInfo.session._sendMayFail("Fetch.continueRequest", {{ requestId: event.requestId }});
            return;
          }}
"""
    + ANCHOR
)


def default_bundle() -> str:
    import playwright

    return os.path.join(
        os.path.dirname(playwright.__file__), "driver", "package", "lib", "coreBundle.js"
    )


def patch_text(text: str) -> str:
    """The patched bundle. Raises ValueError when the anchor is not there exactly once."""
    if MARKER in text:
        return text
    count = text.count(ANCHOR)
    if count != 1:
        raise ValueError(
            f"expected the _onRequestPaused anchor once, found it {count} times; "
            "Playwright moved this code, so re-check the bug before re-anchoring"
        )
    return text.replace(ANCHOR, PATCH)


def main(argv: list[str]) -> int:
    path = argv[1] if len(argv) > 1 else default_bundle()
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    try:
        patched = patch_text(text)
    except ValueError as e:
        print(f"patch-playwright-driver: {path}: {e}", file=sys.stderr)
        return 1
    if patched == text:
        print(f"patch-playwright-driver: {path} is already patched")
        return 0
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(patched)
    # The driver's own node: a syntax error here would kill every browser launch.
    node = os.path.join(os.path.dirname(path), "..", "..", "node")
    if os.path.exists(node):
        subprocess.run([node, "--check", path], check=True)
    print(f"patch-playwright-driver: patched {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
