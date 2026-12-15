"""The installation smoke test reports every layer and fails only on real failures."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("smoke_test", ROOT / "scripts" / "smoke_test.py")
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


@pytest.fixture()
def data_dir(monkeypatch):
    def use(path: Path):
        from bbdp.config import get_settings

        monkeypatch.setenv("BBDP_DATA_DIR", str(path))
        monkeypatch.setenv("MSSQL_SA_PASSWORD", "")
        monkeypatch.setenv("SNOWFLAKE_ACCOUNT", "")
        get_settings.cache_clear()

    yield use
    from bbdp.config import get_settings

    get_settings.cache_clear()


def test_seed_check_passes_on_valid_files(data_dir):
    data_dir(ROOT / "tests" / "fixtures")
    assert "8 files" in smoke.check_seed()


def test_seed_check_names_the_fix_when_data_is_missing(data_dir, tmp_path):
    data_dir(tmp_path)
    with pytest.raises(AssertionError, match="make data"):
        smoke.check_seed()


def test_unconfigured_layers_are_skipped_not_failed(data_dir, capsys):
    data_dir(ROOT / "tests" / "fixtures")
    code = smoke.run({"seed": smoke.check_seed, "sqlserver": smoke.check_sqlserver, "snowflake": smoke.check_snowflake})
    out = capsys.readouterr().out
    assert code == 0
    assert "PASS  seed" in out and "SKIP  sqlserver" in out and "SKIP  snowflake" in out


def test_any_failure_sets_a_failing_exit_code(capsys):
    def broken():
        raise AssertionError("API down")

    assert smoke.run({"ok": lambda: "fine", "api": broken}) == 1
    assert "FAIL  api" in capsys.readouterr().out
