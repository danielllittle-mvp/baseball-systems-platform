"""The CI workflow itself is checked before it runs on GitHub.

A YAML parse is not enough: a `run:` step can be valid YAML and still be broken shell (an
unclosed quote failed the Container images job on main).  Every step must parse as bash.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

WORKFLOWS = sorted((Path(__file__).resolve().parent.parent / ".github" / "workflows").glob("*.yml"))


def run_steps():
    for workflow in WORKFLOWS:
        for job_name, job in yaml.safe_load(workflow.read_text())["jobs"].items():
            for i, step in enumerate(job["steps"]):
                if "run" in step:
                    yield f"{workflow.name}:{job_name}:{step.get('name', i)}", step["run"]


@pytest.mark.skipif(shutil.which("bash") is None, reason="needs bash")
@pytest.mark.parametrize(("step", "script"), list(run_steps()), ids=[s for s, _ in run_steps()])
def test_every_run_step_is_valid_shell(step, script):
    result = subprocess.run(["bash", "-n"], input=script, text=True, capture_output=True, check=False)  # noqa: S603, S607
    assert result.returncode == 0, f"{step}: {result.stderr.strip()}"


def test_workflows_were_found():
    assert WORKFLOWS and len(list(run_steps())) > 20
