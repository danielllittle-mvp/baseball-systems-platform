"""DAG integrity: runs in the CI job that installs Airflow; skipped elsewhere."""

from pathlib import Path

import pytest

airflow = pytest.importorskip("airflow")

DAGS_DIR = Path(__file__).resolve().parent.parent / "dags"


def test_dags_import_without_errors():
    from airflow.models import DagBag

    bag = DagBag(dag_folder=str(DAGS_DIR), include_examples=False)
    assert bag.import_errors == {}
    assert {"legacy_migration_daily", "vendor_register_feed", "mlb_rosters_daily"} <= set(bag.dag_ids)


def test_reconciliation_gates_the_build():
    from airflow.models import DagBag

    dag = DagBag(dag_folder=str(DAGS_DIR), include_examples=False).dags["legacy_migration_daily"]
    assert dag.get_task("build_check_publish").upstream_task_ids == {"reconcile"}
    assert dag.get_task("reconcile").retries == 0


def test_gold_releases_are_serialized_by_one_pool():
    from airflow.models import DagBag

    bag = DagBag(dag_folder=str(DAGS_DIR), include_examples=False)
    assert bag.dags["legacy_migration_daily"].get_task("build_check_publish").pool == "gold_release"
    assert bag.dags["mlb_rosters_daily"].get_task("refresh_current_rosters").pool == "gold_release"


def test_parity_gates_the_publish_inside_one_task():
    from airflow.models import DagBag

    dag = DagBag(dag_folder=str(DAGS_DIR), include_examples=False).dags["legacy_migration_daily"]
    assert "report_parity" not in dag.task_ids  # parity runs before the swap, in build_check_publish
    assert dag.get_task("build_check_publish").downstream_task_ids == set()
