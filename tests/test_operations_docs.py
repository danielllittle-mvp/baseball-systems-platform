"""The operational documentation matches the code (DevOps review DEVOPS-004).

The review found a recovery procedure that the code rejected.  These tests keep every
documented command, Make target and test reference real, and drive each recovery command
through the command line to the function it documents.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from bbdp import pipelines

REPO = Path(__file__).resolve().parent.parent
DOCS = [*sorted((REPO / "docs").glob("*.md")), REPO / "README.md", REPO / "CONTRIBUTING.md"]


def doc_text() -> str:
    return "\n".join(p.read_text() for p in DOCS)


def subcommands() -> set[str]:
    return set(re.findall(r'add_parser\("([\w-]+)"', (REPO / "bbdp" / "pipelines.py").read_text()))


def make_targets() -> set[str]:
    return set(re.findall(r"^([\w-]+):", (REPO / "Makefile").read_text(), re.MULTILINE))


def test_every_documented_pipeline_command_exists():
    documented = set(re.findall(r"python -m bbdp\.pipelines ([\w-]+)", doc_text()))
    assert documented, "no commands found"
    assert documented <= subcommands(), documented - subcommands()


def test_every_documented_make_target_exists():
    documented = set(re.findall(r"`make ([\w-]+)", doc_text())) | set(re.findall(r"^make ([\w-]+)", doc_text(), re.M))
    assert documented <= make_targets(), documented - make_targets()


def test_every_cited_test_exists():
    """Runbook and testing guide cite tests as `path::name`, followed by `::name` for the same file."""
    pattern = re.compile(r"`(tests/[\w/]+\.py)::(\w+)`((?:, `::\w+`)*)")
    cited = 0
    for doc in (REPO / "docs" / "runbook.md", REPO / "docs" / "testing.md"):
        for m in pattern.finditer(doc.read_text()):
            source = (REPO / m.group(1)).read_text()
            for name in [m.group(2), *re.findall(r"`::(\w+)`", m.group(3))]:
                cited += 1
                assert f"def {name}(" in source, f"{doc.name} cites {m.group(1)}::{name}, which does not exist"
    assert cited > 40


def test_no_procedure_republishes_under_an_old_batch_or_release_id():
    text = doc_text()
    assert "legacy-migration --batch-id <previous" not in text
    assert "re-run the batch that produced it" not in text


@pytest.mark.parametrize(
    ("argv", "function", "expected_args"),
    [
        (["rollback-gold"], "rollback_gold", ()),
        (["release-status"], "release_status", ()),
        (["restore-release", "--from-release", "20261213T061502"], "restore_release", ("20261213T061502",)),
        (["legacy-migration", "--batch-id", "20261214T060000"], "legacy_migration", ("20261214T060000",)),
        (["publish-rosters"], "step_refresh_current_rosters", ()),
    ],
)
def test_recovery_commands_reach_the_documented_operation(monkeypatch, capsys, argv, function, expected_args):
    calls = []

    def fake(*args, **_kwargs):
        calls.append(args)
        if function == "release_status":
            return {"live": "A", "staged": "B", "staged_status": "SUPERSEDED"}
        return "20261215T090000"

    monkeypatch.setattr(pipelines, function, fake)
    pipelines.main(argv)
    assert calls and calls[0][: len(expected_args)] == expected_args


def _anchors(markdown: str) -> set[str]:
    """GitHub's heading anchors: lower case, punctuation removed, spaces as hyphens."""
    headings = re.findall(r"^#{1,6} (.+)$", re.sub(r"```.*?```", "", markdown, flags=re.S), re.M)
    return {re.sub(r"[^\w\- ]", "", h.strip().lower()).replace(" ", "-") for h in headings}


def test_every_relative_link_and_anchor_resolves():
    """Documentation review, item 1: cross-references between the guides must not break."""
    broken = []
    for doc in [*DOCS, *sorted(REPO.glob("*.md"))]:
        text = re.sub(r"```.*?```", "", doc.read_text(), flags=re.S)
        for target in re.findall(r"\]\(([^)\s]+)\)", text):
            if re.match(r"[a-z]+:", target):
                continue  # external
            path, _, anchor = target.partition("#")
            linked = (doc.parent / path).resolve() if path else doc
            if not linked.exists():
                broken.append(f"{doc.name}: {target}")
            elif anchor and linked.suffix == ".md" and anchor not in _anchors(linked.read_text()):
                broken.append(f"{doc.name}: {target} (no such heading)")
    assert not broken, broken
