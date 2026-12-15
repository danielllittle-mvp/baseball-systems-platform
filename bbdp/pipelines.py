"""Pipeline entry points, used by the Airflow DAGs and from the command line.

    python -m bbdp.pipelines legacy-migration            # SQL Server -> BRONZE -> SILVER -> checked GOLD release
    python -m bbdp.pipelines legacy-migration --batch-id 20261214T230000   # resume a batch already extracted here
    python -m bbdp.pipelines restore-release --from-release 20261213T061502  # republish a past release's inputs
    python -m bbdp.pipelines vendor-register --feed-date 2026-12-14
    python -m bbdp.pipelines mlb-rosters --date 2026-12-14 [--team-id 108 --team-id 111]
    python -m bbdp.pipelines publish-rosters             # new GOLD release with today's CURRENT_ROSTERS
    python -m bbdp.pipelines parity                      # ad hoc: legacy reports vs the live GOLD release
    python -m bbdp.pipelines rollback-gold               # swap the previous GOLD release back in
    python -m bbdp.pipelines release-status              # confirm the live release after an unclear failure

Each step is a function so Airflow can run, retry, and backfill them individually.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from datetime import date

from bbdp import dq, extract, load_bronze, mlb_api, parity, reconcile, release_inputs, transform, vendor_feed
from bbdp.config import get_settings
from bbdp.connections import mssql, snowflake, split_statements
from bbdp.runlog import alert, new_batch_id, pipeline_run

log = logging.getLogger("bbdp")

LOADER = {"role": "BASEBALL_ENGINEER", "warehouse": "BASEBALL_LOAD_WH"}
TRANSFORMER = {"role": "BASEBALL_ENGINEER", "warehouse": "BASEBALL_TRANSFORM_WH"}


class ReconciliationFailed(Exception):
    pass


class DataQualityFailed(Exception):
    pass


# ---------------------------------------------------------------- legacy migration steps
class BatchNotAvailable(Exception):
    pass


def step_extract() -> dict:
    """Extract the legacy tables.  The batch id is the moment of extraction, never a past date:
    SQL Server holds only current data, so an earlier id would mislabel today's contents."""
    batch_id = new_batch_id()
    manifest = extract.extract_all(batch_id)
    log.info("Extracted %s", {k: v["rows"] for k, v in manifest["tables"].items()})
    return manifest


def step_load_bronze(batch_id: str, triggered_by: str = "manual") -> dict[str, int]:
    extract_dir = get_settings().data_dir / "extracts" / batch_id
    manifest = json.loads((extract_dir / "manifest.json").read_text())
    with snowflake(**LOADER) as conn, pipeline_run(conn, "legacy_load_bronze", batch_id, triggered_by) as run:
        with run.step("put_and_copy") as info:
            loaded = load_bronze.load_all(conn, extract_dir, batch_id, manifest)
            info["rows"] = sum(loaded.values())
    return loaded


def step_reconcile(batch_id: str, triggered_by: str = "manual") -> None:
    with (
        mssql() as ms,
        snowflake(**TRANSFORMER) as conn,
        pipeline_run(conn, "legacy_reconcile", batch_id, triggered_by) as run,
    ):
        with run.step("source_to_bronze") as info:
            checks = reconcile.reconcile(ms, conn, run.run_id, batch_id)
            total, mismatches = reconcile.summarize(checks)
            info["rows"] = total
            info["message"] = f"{len(mismatches)} mismatches of {total} checks"
        if mismatches:
            detail = "\n".join(
                f"{c.table} {c.partition} {c.metric}: source={c.source} target={c.target}" for c in mismatches[:20]
            )
            raise ReconciliationFailed(f"{len(mismatches)} reconciliation mismatches; cutover blocked.\n{detail}")


def step_build_and_publish(batch_id: str, triggered_by: str = "manual", as_of: date | None = None) -> str:
    """Build SILVER and a GOLD candidate from legacy batch `batch_id`, gate it, and publish it.

    Returns the new release id.  The release id names this publication only; the legacy
    batch, vendor file and roster snapshots it was built from are recorded as its inputs.
    Everything from the candidate build to the swap runs in this one step (one Airflow task
    holding the gold_release pool), so no other release can overwrite GOLD_STAGING meanwhile.
    """
    release_id = new_batch_id()
    with snowflake(**TRANSFORMER) as conn, pipeline_run(conn, "build_check_publish", batch_id, triggered_by) as run:
        with run.step("resolve_inputs") as info:
            inputs = release_inputs.resolve_full(
                conn.cursor(), batch_id, as_of or date.today(), release_inputs.RosterExpectation.from_environment()
            )
            variables = release_inputs.silver_variables(inputs)
            info["rows"] = len(inputs)
        with run.step("silver") as info:
            info["rows"] = transform.run_layer(conn, "silver", batch_id, variables=variables)
        with run.step("gold_staging") as info:
            transform.begin_candidate(conn)
            release_inputs.write_candidate(conn, inputs)
            info["rows"] = transform.run_layer(conn, "gold", batch_id, gold_schema="GOLD_STAGING", variables=variables)
        with run.step("data_quality") as info:
            _check_candidate(conn, run, batch_id, info, variables=variables)
        with run.step("report_parity") as info, mssql() as ms:
            _parity_gate(ms, conn, run.run_id, "GOLD_STAGING", info)
        with run.step("publish_release") as info:
            published = transform.publish_release(
                conn,
                release_id,
                kind="FULL",
                rebuilt_sources=transform.FULL_BUILD,
                transformation_run_id=run.run_id,
                validation="Data quality (all checks) and legacy report parity passed",
            )
            info["rows"] = len(published)
            info["message"] = f"release {release_id} from legacy batch {batch_id}: {len(published)} tables"
    return release_id


def restore_release(from_release: str, triggered_by: str = "manual") -> str:
    """Rebuild a past release from its recorded inputs and publish it as a new release.

    The legacy batch, vendor file and roster snapshots are the ones the original release
    used, read from BRONZE (append-only by batch); if any is no longer there exactly, the
    restoration is refused rather than approximated.  The new release records
    RESTORED_FROM_RELEASE_ID and keeps the original source lineage.  Data quality runs in
    full; legacy report parity does not, because SQL Server holds only current data and the
    original release passed parity against the data of its day.
    """
    release_id = new_batch_id()
    with snowflake(**TRANSFORMER) as conn, pipeline_run(conn, "restore_release", from_release, triggered_by) as run:
        with run.step("recorded_inputs") as info:
            transform.require_published(conn, from_release)
            inputs = release_inputs.for_restoration(conn.cursor(), from_release)
            variables = release_inputs.silver_variables(inputs)
            batch_id = variables["batch_id"]
            info["rows"] = len(inputs)
            info["message"] = f"legacy batch {batch_id}, vendor file {variables['vendor_feed_date']}"
        with run.step("silver") as info:
            info["rows"] = transform.run_layer(conn, "silver", batch_id, variables=variables)
        with run.step("gold_staging") as info:
            transform.begin_candidate(conn)
            release_inputs.write_candidate(conn, inputs)
            info["rows"] = transform.run_layer(conn, "gold", batch_id, gold_schema="GOLD_STAGING", variables=variables)
        with run.step("data_quality") as info:
            _check_candidate(conn, run, batch_id, info, variables=variables)
        with run.step("publish_release") as info:
            transform.publish_release(
                conn,
                release_id,
                kind="RESTORE",
                rebuilt_sources=transform.FULL_BUILD,
                transformation_run_id=run.run_id,
                restored_from=from_release,
                validation=(
                    f"Data quality passed; rebuilt from the recorded inputs of {from_release}, which passed legacy "
                    "report parity when it was published (parity is not re-run against today's legacy data)"
                ),
            )
            info["message"] = f"release {release_id} restores {from_release}"
    return release_id


def _parity_gate(ms, conn, run_id: str, gold_schema: str, info: dict) -> None:
    """Compare legacy reports with their rebuilds; any unapproved mismatch stops the release."""
    results = parity.run_parity(ms, conn, run_id, gold_schema)
    blocking = [r for r in results if r.blocks_publish]
    accepted = [r for r in results if r.status == "ACCEPTED"]
    info["rows"] = len(results)
    info["message"] = f"{len(blocking)} mismatches, {len(accepted)} accepted differences"
    for r in accepted:
        alert(f"Parity: accepted difference in {r.spec.gold_table}.{r.metric}", r.note or "")
    if blocking:
        detail = "\n".join(
            f"{r.spec.gold_table}.{r.metric}: legacy={r.legacy} snowflake={r.snowflake}" for r in blocking
        )
        raise ReconciliationFailed(f"Report parity failed; release not published, current GOLD kept.\n{detail}")


def _check_candidate(
    conn, run, batch_id: str, info: dict, release_kind: str = "FULL", variables: dict[str, str] | None = None
) -> None:
    """Run the data quality checks for this kind of release against the GOLD_STAGING candidate.

    A full build runs every check (SILVER and GOLD).  A roster release runs only the checks
    marked for it, which read the candidate alone: SILVER may already hold a newer build
    that failed its own gates, and must not influence a release cloned from the live one.
    """
    checks = dq.load_checks(release_kind=release_kind)
    results = dq.run_checks(conn, checks, {"batch_id": batch_id, **(variables or {}), "gold": "GOLD_STAGING"})
    dq.record_results(conn, run.run_id, results)
    failed = [r for r in results if not r.passed]
    info["rows"] = len(results)
    info["message"] = f"{len(failed)} of {len(results)} checks failed"
    for r in failed:
        if not r.blocks_publish:
            alert(f"Data quality warning: {r.check.name}", f"{r.failing_rows} rows. {r.check.description}")
    blocking = [r for r in results if r.blocks_publish]
    if blocking:
        names = ", ".join(f"{r.check.name} ({r.failing_rows})" for r in blocking)
        raise DataQualityFailed(f"GOLD not published; blocking checks failed: {names}")


def step_refresh_current_rosters(
    triggered_by: str = "manual",
    as_of: date | None = None,
    expectation: release_inputs.RosterExpectation | None = None,
) -> str:
    """Publish a new release with current rosters: clone the live release, rebuild the roster data, check, swap.

    The roster snapshots used (the newest per club and roster type on or before `as_of`) and
    every expected club without one are recorded in the release's inputs; the roster checks
    block a release with a missing club, an empty roster, or duplicate memberships.  The SQL
    resolves players through the candidate's own DIM_PLAYER (cloned from the live release),
    never through SILVER, so rosters and players always come from one release.
    """
    release_id = new_batch_id()
    expectation = expectation or release_inputs.RosterExpectation.from_environment()
    sql = (transform.TRANSFORM_DIR / "gold" / "040_current_rosters.sql").read_text()
    with snowflake(**TRANSFORMER) as conn, pipeline_run(conn, "rosters_release", release_id, triggered_by) as run:
        with run.step("candidate_from_published"):
            transform.candidate_from_published(conn)
        with run.step("resolve_roster_inputs") as info:
            rosters = release_inputs.roster_inputs(conn.cursor(), as_of or date.today(), expectation)
            release_inputs.replace_candidate_source(conn, transform.MLB_ROSTERS, rosters)
            missing = [i.input_key for i in rosters if i.status == "MISSING"]
            info["rows"] = len(rosters)
            info["message"] = f"{len(rosters) - len(missing)} snapshots; missing {missing or 'none'}"
        with run.step("current_rosters") as info:
            cur = conn.cursor()
            statements = split_statements(transform.render(sql, release_id, "GOLD_STAGING"))
            for statement in statements:
                cur.execute(statement)
            info["rows"] = len(statements)
        with run.step("data_quality") as info:
            _check_candidate(conn, run, release_id, info, release_kind="ROSTERS")
        with run.step("publish_release") as info:
            published = transform.publish_release(
                conn,
                release_id,
                kind="ROSTERS",
                rebuilt_sources=transform.ROSTER_REFRESH,
                rebuilt_tables=transform.ROSTER_TABLES,
                transformation_run_id=run.run_id,
                validation="Roster completeness and integrity checks passed (no legacy report changes)",
            )
            info["rows"] = len(published)
            info["message"] = f"release {release_id}"
    return release_id


def rollback_gold(triggered_by: str = "manual") -> str:
    """Swap the previous GOLD release back in (until the next build starts)."""
    with snowflake(**TRANSFORMER) as conn, pipeline_run(conn, "rollback_release", None, triggered_by) as run:
        with run.step("swap_previous_release") as info:
            restored = transform.rollback_release(conn)
            info["message"] = f"restored release {restored}"
    return restored


def release_status(triggered_by: str = "manual") -> dict:
    """Confirm which release GOLD serves, lock GOLD_STAGING, and settle unrecorded outcomes."""
    with snowflake(**TRANSFORMER) as conn, pipeline_run(conn, "release_status", None, triggered_by) as run:
        with run.step("reconcile_release_state") as info:
            state = transform.reconcile_release_state(conn)
            info["message"] = f"live {state['live']}; GOLD_STAGING holds {state['staged']} ({state['staged_status']})"
    return state


def step_parity(triggered_by: str = "manual") -> None:
    """Ad hoc parity check of the live GOLD release (the pipeline gates each candidate before publishing)."""
    with (
        mssql() as ms,
        snowflake(**TRANSFORMER) as conn,
        pipeline_run(conn, "report_parity", None, triggered_by) as run,
    ):
        with run.step("legacy_vs_gold") as info:
            results = parity.run_parity(ms, conn, run.run_id, "GOLD")
            bad = [r for r in results if r.blocks_publish]
            info["rows"] = len(results)
            info["message"] = f"{len(bad)} mismatches"
        if bad:
            detail = "\n".join(
                f"{r.spec.gold_table}.{r.metric}: legacy={r.legacy} snowflake={r.snowflake}" for r in bad
            )
            raise ReconciliationFailed(f"Report parity failed for the live release.\n{detail}")


def legacy_migration(batch_id: str | None = None, triggered_by: str = "manual") -> str:
    """Extract, load, reconcile, build, check and publish.  Returns the new release id.

    With batch_id, resume a batch whose extract is on this machine (for example after a
    failed gate was fixed).  A batch is never re-extracted under its old id: that would
    label today's SQL Server contents with an earlier extraction.  To republish a past
    release, use restore_release, which rebuilds from the inputs recorded with it.
    """
    if batch_id is None:
        batch_id = step_extract()["batch_id"]
    elif not (get_settings().data_dir / "extracts" / batch_id / "manifest.json").exists():
        raise BatchNotAvailable(
            f"Batch {batch_id} was not extracted on this machine.  A new extract would record current SQL Server "
            "data under an earlier batch id.  Run without --batch-id for a new extract, or use "
            "`restore-release --from-release <release id>` to republish a past release from its recorded inputs."
        )
    step_load_bronze(batch_id, triggered_by)
    step_reconcile(batch_id, triggered_by)
    return step_build_and_publish(batch_id, triggered_by)


# ---------------------------------------------------------------- vendor feed
def feed_has_arrived(feed_date: date) -> bool:
    """Sensor poke: True once the vendor file is in the landing zone."""
    return vendor_feed.feed_path(feed_date).exists()


def record_feed_late(feed_date: date) -> None:
    """Called once when the arrival sensor times out (the feed missed its deadline)."""
    path = vendor_feed.feed_path(feed_date)
    with snowflake(**LOADER) as conn:
        vendor_feed.record_arrival(conn, feed_date, None, None, "LATE", f"Not received by deadline: {path}")
    alert(f"Vendor feed late: {vendor_feed.FEED} {feed_date}", f"Expected {path}")


def vendor_register(feed_date: date, triggered_by: str = "manual") -> int:
    path = vendor_feed.feed_path(feed_date)
    if not path.exists():
        raise vendor_feed.FeedNotArrived(f"No vendor file at {path}")
    with snowflake(**LOADER) as conn, pipeline_run(conn, "vendor_register", feed_date.isoformat(), triggered_by) as run:
        with run.step("validate") as info:
            check = vendor_feed.validate_file(path, vendor_feed.previous_accepted_rows(conn, feed_date))
            info["rows"] = check.rows
            if not check.ok:
                moved = vendor_feed.quarantine(path, feed_date)
                message = "; ".join(check.errors)
                vendor_feed.record_arrival(conn, feed_date, path.name, check.rows, "QUARANTINED", message)
                raise vendor_feed.FeedRejected(f"Quarantined to {moved}: {message}")
        with run.step("load_bronze") as info:
            loaded = vendor_feed.load_feed(conn, path, feed_date, new_batch_id(), expected_rows=check.rows)
            vendor_feed.record_arrival(conn, feed_date, path.name, loaded, "ACCEPTED", "Loaded to BRONZE")
            info["rows"] = loaded
    return loaded


# ---------------------------------------------------------------- MLB Stats API
def mlb_rosters(on_date: date, team_ids: list[int], roster_type: str = "40Man", triggered_by: str = "manual") -> int:
    batch_id = new_batch_id()
    with snowflake(**LOADER) as conn, pipeline_run(conn, "mlb_rosters", on_date.isoformat(), triggered_by) as run:
        with run.step("fetch_and_load") as info:
            for team_id in team_ids:
                payload = mlb_api.fetch_roster(team_id, roster_type, on_date)
                path = mlb_api.save_payload(payload, team_id, roster_type, on_date)
                mlb_api.load_payload(conn, payload, team_id, roster_type, on_date, batch_id, path.name)
            info["rows"] = len(team_ids)
    return len(team_ids)


ALL_MLB_TEAM_IDS = list(release_inputs.ALL_MLB_TEAM_IDS)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("legacy-migration")
    p.add_argument("--batch-id")
    p = sub.add_parser("vendor-register")
    p.add_argument("--feed-date", default=date.today().isoformat())
    p = sub.add_parser("mlb-rosters")
    p.add_argument("--date", default=date.today().isoformat())
    p.add_argument("--team-id", type=int, action="append", help="MLB team id; repeat for several (default: all 30)")
    sub.add_parser("publish-rosters")
    sub.add_parser("parity")
    sub.add_parser("rollback-gold")
    sub.add_parser("release-status")
    p = sub.add_parser("restore-release")
    p.add_argument("--from-release", required=True, help="a release id from OPS.RELEASE_HISTORY")
    args = parser.parse_args(argv)

    if args.command == "legacy-migration":
        print(f"release {legacy_migration(args.batch_id)} published")
    elif args.command == "vendor-register":
        print(f"{vendor_register(date.fromisoformat(args.feed_date)):,} register rows loaded")
    elif args.command == "mlb-rosters":
        teams = args.team_id or ALL_MLB_TEAM_IDS
        print(f"{mlb_rosters(date.fromisoformat(args.date), teams)} rosters loaded")
    elif args.command == "publish-rosters":
        print(f"release {step_refresh_current_rosters()} published")
    elif args.command == "parity":
        step_parity()
        print("Report parity: all metrics match")
    elif args.command == "rollback-gold":
        print(f"release {rollback_gold()} restored to GOLD")
    elif args.command == "restore-release":
        print(f"release {restore_release(args.from_release)} published, restoring {args.from_release}")
    elif args.command == "release-status":
        state = release_status()
        print(f"GOLD serves {state['live']}; GOLD_STAGING holds {state['staged']} ({state['staged_status']}), locked")
    return 0


if __name__ == "__main__":
    sys.exit(main())
