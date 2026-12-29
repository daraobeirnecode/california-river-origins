"""Run the data pipeline in order: download, hillshade + prepare, network, validate, export."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def step(*names: str) -> None:
    """Run scripts side by side and stop on the first failure."""
    jobs = [subprocess.Popen([sys.executable, str(HERE / f"{n}.py")]) for n in names]
    if any([job.wait() for job in jobs]):
        sys.exit(f"failed: {', '.join(names)}")


if __name__ == "__main__":
    step("download")
    step("prepare", "hillshade")
    step("network")
    step("validate")
    step("export")
