"""Apply: write the rendered enforcement state locally, atomically.

Local-only by design: the spike never talks to a proxy, DNS, or any service.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

from .plan import render_state_json


def apply_state(out_path: str | Path, rendered_json: str) -> None:
    """Write rendered JSON atomically (temp file + rename on the same filesystem)."""
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(out.parent), prefix=".apply-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(rendered_json)
        os.replace(tmp_name, out)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def rendered_for(policy) -> str:
    from .plan import render_state

    return render_state_json(render_state(policy))
