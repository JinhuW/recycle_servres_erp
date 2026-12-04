"""What deploy/patch-playwright-driver.py does to the Playwright driver bundle, without a browser.

    .venv-aimm/bin/python -m pytest scripts/tests/test_patch_playwright_driver.py

The live check, a page that hangs behind an authenticated proxy, is
scripts/driver-restart-repro.py, run inside the worker image.
"""

from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "patch-playwright-driver.py"
spec = importlib.util.spec_from_file_location("patch_playwright_driver", SCRIPT)
patcher = importlib.util.module_from_spec(spec)
sys.modules["patch_playwright_driver"] = patcher
spec.loader.exec_module(patcher)  # type: ignore[union-attr]

# `_onRequestPaused`'s else branch as Playwright 1.64.1 bundles it.
ON_REQUEST_PAUSED = """\
        } else {
          const existingRequest = this._requestIdToRequest.get(requestId);
          const alreadyContinuedParams = existingRequest?._originalRequestRoute?._alreadyContinuedParams;
          if (alreadyContinuedParams && !event.redirectedRequestId) {
            sessionInfo.session._sendMayFail("Fetch.continueRequest", {
              ...alreadyContinuedParams,
              requestId: event.requestId
            });
            return;
          }
          this._requestIdToRequestPausedEvent.set(requestId, { sessionInfo, event });
        }
"""


def test_continues_a_restart_before_parking_it() -> None:
    patched = patcher.patch_text(ON_REQUEST_PAUSED)
    guard = patched.index(patcher.MARKER)
    park = patched.index("this._requestIdToRequestPausedEvent.set(")
    assert guard < park
    branch = patched[guard:park]
    assert 'Fetch.continueRequest", { requestId: event.requestId }' in branch
    assert "return;" in branch
    # Redirects and routed requests keep Playwright's own path.
    head = patched[patched.rindex("if (", 0, guard) : guard]
    for condition in (
        "existingRequest",
        "!event.redirectedRequestId",
        "!this._userRequestInterceptionEnabled",
        'existingRequest.request.url().split("#")[0] === event.request.url',
    ):
        assert condition in head


def test_a_second_run_changes_nothing() -> None:
    once = patcher.patch_text(ON_REQUEST_PAUSED)
    assert patcher.patch_text(once) == once


@pytest.mark.parametrize("copies", [0, 2])
def test_refuses_an_anchor_that_moved(copies: int) -> None:
    text = ON_REQUEST_PAUSED.replace(patcher.ANCHOR, "") + patcher.ANCHOR * copies
    with pytest.raises(ValueError, match=f"found it {copies} times"):
        patcher.patch_text(text)


def test_main_patches_a_file_and_reports_a_moved_anchor(tmp_path: Path, capsys) -> None:
    bundle = tmp_path / "coreBundle.js"
    bundle.write_text(ON_REQUEST_PAUSED, encoding="utf-8")
    assert patcher.main(["patch", str(bundle)]) == 0
    assert patcher.MARKER in bundle.read_text(encoding="utf-8")
    assert patcher.main(["patch", str(bundle)]) == 0
    assert "already patched" in capsys.readouterr().out

    bundle.write_text("no anchor here", encoding="utf-8")
    assert patcher.main(["patch", str(bundle)]) == 1
    assert "found it 0 times" in capsys.readouterr().err


def test_anchors_in_the_installed_driver() -> None:
    try:
        path = patcher.default_bundle()
    except ImportError:
        pytest.skip("no playwright in this venv")
    if not os.path.exists(path):
        pytest.skip(f"no driver bundle at {path}")
    text = Path(path).read_text(encoding="utf-8")
    assert patcher.MARKER in patcher.patch_text(text)
