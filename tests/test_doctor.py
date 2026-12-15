"""`make doctor` (scripts/doctor.py): DevOps review DEVOPS-001.

The reviewer's failure: Python 3.12 on a Mac, pymssql compiled from source because no wheel
matched, and the build stopped at 'sqlfront.h' not found.  pymssql 2.4.8 publishes macOS
wheels for macOS 15 and later only, so these tests simulate the platforms around that line.
"""

from __future__ import annotations

import importlib.util
import platform
import sys
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("doctor", Path(__file__).parent.parent / "scripts" / "doctor.py")
doctor = importlib.util.module_from_spec(spec)
sys.modules["doctor"] = doctor  # dataclasses look their module up here
spec.loader.exec_module(doctor)


def on_macos(monkeypatch, version: str, machine: str = "arm64"):
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(platform, "mac_ver", lambda: (version, ("", "", ""), machine))
    monkeypatch.setattr(platform, "machine", lambda: machine)


def statuses(results):
    return {r.name: r.status for r in results}


def test_the_reviewers_mac_is_diagnosed_before_pip_runs(monkeypatch):
    on_macos(monkeypatch, "14.6")
    monkeypatch.setattr(doctor, "freetds_headers_found", lambda: None)
    monkeypatch.setattr(doctor, "find_compiler", lambda: "/usr/bin/clang")
    results = statuses(doctor.check_native_build())
    assert results["SQL Server driver (pymssql)"] == "WARN"  # will compile from source
    assert results["FreeTDS headers"] == "FAIL"
    fix = next(r.fix for r in doctor.check_native_build() if r.name == "FreeTDS headers")
    assert "brew install freetds" in fix


def test_macos_15_installs_the_prebuilt_wheel(monkeypatch):
    on_macos(monkeypatch, "15.2")
    assert statuses(doctor.check_native_build()) == {"SQL Server driver (pymssql)": "PASS"}


@pytest.mark.parametrize("machine", ["arm64", "x86_64"])
def test_intel_and_apple_silicon_follow_the_same_macos_rule(monkeypatch, machine):
    on_macos(monkeypatch, "13.7", machine)
    assert not doctor.pymssql_wheel_available()
    on_macos(monkeypatch, "15.0", machine)
    assert doctor.pymssql_wheel_available()


def test_old_linux_needs_freetds_and_python_headers(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(platform, "libc_ver", lambda: ("glibc", "2.27"))
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    monkeypatch.setattr(doctor, "freetds_headers_found", lambda: None)
    monkeypatch.setattr(doctor, "find_compiler", lambda: None)
    monkeypatch.setattr(doctor, "python_include_dir", lambda: "/nonexistent/include")
    results = statuses(doctor.check_native_build())
    assert results["FreeTDS headers"] == "FAIL"
    assert results["C compiler"] == "FAIL" and results["Python development headers"] == "FAIL"


def test_freetds_headers_are_found_where_homebrew_puts_them(monkeypatch, tmp_path):
    (tmp_path / "include").mkdir()
    (tmp_path / "include" / "sqlfront.h").write_text("")
    monkeypatch.setattr(doctor.shutil, "which", lambda name: "/opt/homebrew/bin/brew" if name == "brew" else None)
    monkeypatch.setattr(doctor, "_run", lambda cmd, timeout=20: (0, str(tmp_path)))
    assert doctor.freetds_headers_found() == tmp_path / "include"


def test_unsupported_python_fails(monkeypatch):
    monkeypatch.setattr(sys, "version_info", (3, 14, 0, "final", 0))
    assert doctor.check_python().status == "FAIL"


def test_key_file_checks(tmp_path):
    key = tmp_path / "rsa_key.p8"
    assert doctor.check_key_file("K", str(key)).status == "FAIL"  # missing
    key.write_text("-----BEGIN ENCRYPTED PRIVATE KEY-----\n")
    assert "encrypted" in doctor.check_key_file("K", str(key)).detail
    key.write_text("-----BEGIN PRIVATE KEY-----\n")
    key.chmod(0o644)
    assert doctor.check_key_file("K", str(key)).status == "WARN"  # readable by others
    key.chmod(0o600)
    assert doctor.check_key_file("K", str(key)).status == "PASS"


def test_environment_placeholders_are_reported(tmp_path, monkeypatch):
    monkeypatch.setattr(doctor, "REPO", tmp_path)
    (tmp_path / ".env").write_text("SNOWFLAKE_ACCOUNT=myorg-myaccount\nSNOWFLAKE_USER=your_user\n")
    (tmp_path / ".env").chmod(0o600)
    for k in doctor.REQUIRED_ENV:
        monkeypatch.delenv(k, raising=False)
    results = {r.name: r for r in doctor.check_environment()}
    assert results["Required settings"].status == "FAIL"
    assert "SNOWFLAKE_ACCOUNT" in results["Required settings"].detail


def test_preflight_never_blocks_setup_for_a_missing_project_venv(monkeypatch):
    monkeypatch.setattr(doctor, "check_venv", lambda: doctor.Result("FAIL", "Virtual environment", "no .venv"))
    monkeypatch.setattr(doctor, "check_native_build", lambda: [])
    venv = next(r for r in doctor.run(preflight=True) if r.name == "Virtual environment")
    assert venv.status == "WARN"


def test_doctor_uses_only_the_standard_library():
    """It runs before `make setup` has installed anything."""
    source = (Path(__file__).parent.parent / "scripts" / "doctor.py").read_text()
    imports = {line.split()[1].split(".")[0] for line in source.splitlines() if line.startswith(("import ", "from "))}
    assert imports <= set(sys.stdlib_module_names) | {"__future__"}
